"""Short-lived, per-poster rendezvous between Modal gift_draft_preview and a signed-in Mac."""
from __future__ import annotations

import base64
import json
import queue
import time
import uuid

PROVIDER = "gemini_web"
QUEUE_NAME = "creativerush-regalos-gemini-web-v1"
REQUEST_SECONDS = 120
CHUNK = 768 * 1024  # Each Modal Queue item, including serialization, must fit in 1 MiB.
MAX_BYTES = 36 * 1024 * 1024  # Four 6 MiB references encoded as base64, plus the prompt.
TTL = REQUEST_SECONDS + 60


def browser_queue():
    import modal

    return modal.Queue.from_name(QUEUE_NAME, create_if_missing=True)


def _put_bytes(q, partition: str, data: bytes) -> int:
    if not 0 < len(data) <= MAX_BYTES:
        raise ValueError("GEMINI_WEB_INVALID_SIZE")
    for start in range(0, len(data), CHUNK):
        q.put(data[start : start + CHUNK], partition=partition, partition_ttl=TTL, timeout=10)
    return len(data)


def _get_bytes(q, partition: str, size: int, deadline: float) -> bytes:
    if not 0 < size <= MAX_BYTES:
        raise ValueError("GEMINI_WEB_INVALID_SIZE")
    data = bytearray()
    while len(data) < size:
        chunk = q.get(partition=partition, timeout=max(0.1, deadline - time.time()))
        if not isinstance(chunk, bytes) or len(chunk) != min(CHUNK, size - len(data)):
            raise ValueError("GEMINI_WEB_INCOMPLETE")
        data.extend(chunk)
    return bytes(data)


def generate_image(prompt: str, *, aspect_ratio: str = "3:4", reference_images_b64=None, queue_client=None) -> dict:
    """Send prompt, ratio and references only. Never forward API keys or order metadata."""
    q = queue_client if queue_client is not None else browser_queue()
    job_id = uuid.uuid4().hex
    deadline = time.time() + REQUEST_SECONDS
    request = json.dumps({
        "prompt": prompt,
        "ratio": aspect_ratio,
        "references": reference_images_b64 or [],
    }).encode()
    try:
        size = _put_bytes(q, "in-" + job_id, request)
        q.put((job_id, deadline, size), partition="jobs", partition_ttl=TTL, timeout=10)
        status, length = q.get(partition="status-" + job_id, timeout=max(0.1, deadline - time.time()))
        if status != "ok":
            raise RuntimeError(status)
        data = _get_bytes(q, "out-" + job_id, length, deadline)
    except (queue.Empty, queue.Full):
        raise RuntimeError("GEMINI_WEB_TIMEOUT") from None
    if not data.startswith(b"\xff\xd8\xff") or not data.endswith(b"\xff\xd9"):
        raise RuntimeError("GEMINI_WEB_INVALID_JPEG")
    return {
        "image_bytes": data,
        "image_b64": base64.b64encode(data).decode("ascii"),
        "mime_type": "image/jpeg",
        "model": PROVIDER,
    }


class BrowserError(RuntimeError):
    """Only stable error codes, never prompt text, URLs or browser diagnostics."""


def process_one(q, render) -> str:
    job_id, deadline, size = q.get(partition="jobs", timeout=15)
    if time.time() >= deadline:
        return "expired"
    try:
        request = json.loads(_get_bytes(q, "in-" + job_id, size, deadline))
        data = render(**request, deadline=deadline - 8)
        if time.time() >= deadline:
            return "expired"
        length = _put_bytes(q, "out-" + job_id, data)
        status = "ok"
    except BrowserError as exc:
        status, length = str(exc), 0
    except Exception:
        status, length = "GEMINI_WEB_FAILED", 0
    q.put((status, length), partition="status-" + job_id, partition_ttl=TTL, timeout=10)
    return status
