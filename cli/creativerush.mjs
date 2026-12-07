#!/usr/bin/env node
/**
 * CreativeRush CLI (@creativerush/cli)
 *
 * Official zero-dependency Node 20+ CLI for CreativeRush AI.
 * Communicates with CreativeRush's Hosted MCP endpoint (POST <baseUrl>/api/mcp,
 * JSON-RPC 2.0 tools/call) so every terminal command stays in 100% parity with
 * the Hosted MCP server used by Claude Desktop, Claude Code, Cursor, ChatGPT,
 * Codex, and OpenClaw.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const CLI_NAME = 'creativerush';
export const PACKAGE_NAME = '@creativerush/cli';
export const CLI_VERSION = '1.0.0';
export const DEFAULT_API_URL = 'https://creativerushai.com';
export const DEFAULT_POLL_INTERVAL_MS = 3000;
export const DEFAULT_POLL_TIMEOUT_SEC = 600;

const TOKEN_PLACEHOLDER = 'cr_live_YOUR_API_TOKEN';

const PREVIEW_READY_STATUSES = new Set([
  'awaiting_approval',
  'awaiting_still_approval',
  'preview_ready',
  'ready',
  'succeeded',
]);

const RENDER_READY_STATUSES = new Set(['succeeded', 'completed', 'done']);

const TERMINAL_ERROR_STATUSES = new Set([
  'failed',
  'error',
  'cancelled',
  'canceled',
  'timed_out',
  'timeout',
  'rejected',
]);

export class CliError extends Error {
  constructor(message, { code = 'CLI_ERROR', exitCode = 1, details = null } = {}) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.exitCode = exitCode;
    this.details = details;
  }
}

/* -------------------------------------------------------------------------- */
/* Configuration & Token Storage (strict 0600 permissions)                    */
/* -------------------------------------------------------------------------- */

export const UPLOAD_MIME_BY_EXT = Object.freeze({
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
});

export function normalizeBaseUrl(rawUrl) {
  const value = String(rawUrl || DEFAULT_API_URL).trim();
  if (!value) return DEFAULT_API_URL;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new CliError(`Invalid API URL: "${value}". Expected https://...`, {
      code: 'INVALID_URL',
      exitCode: 2,
    });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new CliError(`Unsupported URL protocol "${parsed.protocol}". Use https:// or http://.`, {
      code: 'INVALID_URL',
      exitCode: 2,
    });
  }
  let normalized = parsed.href.replace(/\/+$/, '');
  if (normalized.endsWith('/api/mcp')) {
    normalized = normalized.slice(0, -'/api/mcp'.length);
  } else if (normalized.endsWith('/api/upload')) {
    normalized = normalized.slice(0, -'/api/upload'.length);
  }
  return normalized;
}

export function getMcpEndpoint(baseUrl) {
  return `${normalizeBaseUrl(baseUrl)}/api/mcp`;
}

export function getUploadEndpoint(baseUrl) {
  return `${normalizeBaseUrl(baseUrl)}/api/upload`;
}

export function detectMimeType(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  const mime = UPLOAD_MIME_BY_EXT[ext];
  if (!mime) {
    const supported = Object.keys(UPLOAD_MIME_BY_EXT)
      .map((e) => e.slice(1))
      .join(', ');
    throw new CliError(
      `Unsupported file extension "${ext || '(none)'}" for "${filePath}". Supported: ${supported}.`,
      { code: 'UNSUPPORTED_FILE_TYPE', exitCode: 2 },
    );
  }
  return mime;
}

function isExistingLocalFile(rawPath, cwd) {
  if (!rawPath) return false;
  const candidate = path.resolve(cwd, String(rawPath));
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

export function getConfigDir(env = process.env) {
  const override = String(env?.CREATIVERUSH_CONFIG_DIR || '').trim();
  if (override) return path.resolve(override);
  const home = String(env?.HOME || env?.USERPROFILE || '').trim() || os.homedir();
  return path.join(home, '.config', 'creativerush');
}

export function getConfigPath(env = process.env) {
  return path.join(getConfigDir(env), 'config.json');
}

export function readConfig(env = process.env) {
  const configPath = getConfigPath(env);
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      return {};
    }
    throw new CliError(`Could not read config at ${configPath}: ${err.message}`, {
      code: 'CONFIG_READ_ERROR',
    });
  }
}

export function writeConfig(config, env = process.env) {
  const configDir = getConfigDir(env);
  const configPath = getConfigPath(env);
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(configDir, 0o700);
  } catch {
    // Non-POSIX filesystems may ignore chmod.
  }
  const payload = JSON.stringify(
    {
      ...config,
      updatedAt: new Date().toISOString(),
    },
    null,
    2,
  ) + '\n';
  fs.writeFileSync(configPath, payload, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(configPath, 0o600);
  } catch {
    // Non-POSIX filesystems may ignore chmod.
  }
  return configPath;
}

export function clearConfigToken(env = process.env) {
  const configPath = getConfigPath(env);
  const existing = readConfig(env);
  const hadToken = Boolean(existing.token);
  if (fs.existsSync(configPath)) {
    const next = { ...existing };
    delete next.token;
    delete next.updatedAt;
    if (Object.keys(next).length === 0) {
      fs.unlinkSync(configPath);
    } else {
      writeConfig(next, env);
    }
  }
  return { configPath, hadToken };
}

export function resolveRuntimeAuth({ env = process.env, urlFlag = null, tokenFlag = null } = {}) {
  const config = readConfig(env);
  const token = String(
    tokenFlag || env?.CREATIVERUSH_API_TOKEN || config.token || '',
  ).trim();
  const rawUrl = urlFlag || env?.CREATIVERUSH_API_URL || config.apiUrl || DEFAULT_API_URL;
  const baseUrl = normalizeBaseUrl(rawUrl);
  const tokenSource = tokenFlag
    ? 'flag'
    : env?.CREATIVERUSH_API_TOKEN
      ? 'env'
      : config.token
        ? 'config'
        : 'none';
  return {
    token,
    baseUrl,
    mcpUrl: getMcpEndpoint(baseUrl),
    tokenSource,
    configPath: getConfigPath(env),
  };
}

export function redactToken(token) {
  const raw = String(token || '').trim();
  if (!raw) return TOKEN_PLACEHOLDER;
  if (raw.length <= 12) return `${raw.slice(0, 4)}...`;
  const prefixLen = raw.startsWith('cr_live_') || raw.startsWith('cr_test_') ? 12 : 6;
  return `${raw.slice(0, prefixLen)}...${raw.slice(-4)}`;
}

/* -------------------------------------------------------------------------- */
/* MCP JSON-RPC 2.0 Client                                                    */
/* -------------------------------------------------------------------------- */

function parseSseJsonRpc(text) {
  const lines = String(text || '').split(/\r?\n/);
  let lastData = null;
  for (const line of lines) {
    if (line.startsWith('data:')) {
      const candidate = line.slice(5).trim();
      if (!candidate || candidate === '[DONE]') continue;
      try {
        lastData = JSON.parse(candidate);
      } catch {
        // Ignore non-JSON SSE keepalives.
      }
    }
  }
  return lastData;
}

function extractMcpToolPayload(result) {
  if (!result || typeof result !== 'object') {
    return result;
  }

  let textContent = '';
  if (Array.isArray(result.content)) {
    const textParts = result.content
      .filter((item) => item && item.type === 'text' && typeof item.text === 'string')
      .map((item) => item.text);
    textContent = textParts.join('\n').trim();
  }

  let parsedText = null;
  if (textContent) {
    try {
      parsedText = JSON.parse(textContent);
    } catch {
      parsedText = null;
    }
  }

  const payload =
    result.structuredContent && typeof result.structuredContent === 'object'
      ? result.structuredContent
      : parsedText !== null
        ? parsedText
        : textContent
          ? { text: textContent }
          : result;

  if (result.isError) {
    const errMsg =
      (payload && typeof payload === 'object' && (payload.error || payload.message)) ||
      textContent ||
      'MCP tool returned an error.';
    const errCode =
      (payload && typeof payload === 'object' && payload.code) || 'MCP_TOOL_ERROR';
    throw new CliError(String(errMsg), {
      code: String(errCode),
      details: payload && typeof payload === 'object' ? payload : null,
    });
  }

  return payload;
}

let rpcSequence = 1;

export async function callMcpTool({
  baseUrl,
  token = '',
  toolName,
  args = {},
  fetchImpl = globalThis.fetch,
  requestId = null,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new CliError('Fetch API is not available. Requires Node.js 20+.', {
      code: 'RUNTIME_ERROR',
    });
  }

  const endpoint = getMcpEndpoint(baseUrl);
  const id = requestId ?? rpcSequence++;
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'user-agent': `${CLI_NAME}-cli/${CLI_VERSION}`,
  };
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }

  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: {
          name: toolName,
          arguments: args,
        },
      }),
    });
  } catch (err) {
    throw new CliError(`Network error reaching ${endpoint}: ${err.message}`, {
      code: 'NETWORK_ERROR',
    });
  }

  const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
  const rawBody = await response.text();
  let rpcPayload = null;
  if (contentType.includes('text/event-stream')) {
    rpcPayload = parseSseJsonRpc(rawBody);
  } else if (rawBody.trim()) {
    try {
      rpcPayload = JSON.parse(rawBody);
    } catch {
      rpcPayload = null;
    }
  }

  if (!response.ok) {
    const serverMessage =
      rpcPayload?.error?.message ||
      rpcPayload?.error ||
      rpcPayload?.message ||
      rawBody.trim().slice(0, 240) ||
      `HTTP ${response.status}`;

    if (response.status === 401 || response.status === 403) {
      throw new CliError(
        `Authentication failed (${response.status}): ${serverMessage}. Run "creativerush login --token cr_live_..." to configure a valid token.`,
        { code: 'UNAUTHORIZED', details: rpcPayload },
      );
    }
    throw new CliError(`API request failed (HTTP ${response.status}): ${serverMessage}`, {
      code: `HTTP_${response.status}`,
      details: rpcPayload,
    });
  }

  if (!rpcPayload || typeof rpcPayload !== 'object') {
    throw new CliError(`Invalid JSON-RPC response from ${endpoint}.`, {
      code: 'INVALID_RESPONSE',
    });
  }

  if (rpcPayload.error) {
    const errObj = rpcPayload.error;
    const message = typeof errObj === 'string' ? errObj : errObj.message || 'MCP error';
    const code =
      typeof errObj === 'object' && errObj.code != null ? String(errObj.code) : 'MCP_RPC_ERROR';
    throw new CliError(message, {
      code,
      details: typeof errObj === 'object' ? errObj.data ?? null : null,
    });
  }

  return extractMcpToolPayload(rpcPayload.result);
}

export async function uploadLocalFile({
  baseUrl,
  token,
  filePath,
  cwd = process.cwd(),
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new CliError('Fetch API is not available. Requires Node.js 20+.', {
      code: 'RUNTIME_ERROR',
    });
  }

  const resolvedPath = path.resolve(cwd, String(filePath || ''));
  let stat;
  try {
    stat = fs.statSync(resolvedPath);
  } catch (err) {
    throw new CliError(`Local file not found: ${resolvedPath}`, {
      code: 'FILE_NOT_FOUND',
      exitCode: 2,
      details: { path: resolvedPath, reason: err.code || err.message },
    });
  }
  if (!stat.isFile()) {
    throw new CliError(`Path is not a file: ${resolvedPath}`, {
      code: 'FILE_NOT_FOUND',
      exitCode: 2,
    });
  }

  const mimeType = detectMimeType(resolvedPath);
  let buffer;
  try {
    buffer = fs.readFileSync(resolvedPath);
  } catch (err) {
    throw new CliError(`Could not read file ${resolvedPath}: ${err.message}`, {
      code: 'FILE_READ_ERROR',
      exitCode: 2,
    });
  }
  if (buffer.length === 0) {
    throw new CliError(`File is empty (0 bytes): ${resolvedPath}`, {
      code: 'EMPTY_FILE',
      exitCode: 2,
    });
  }

  const fileName = path.basename(resolvedPath);
  const safeHeaderFileName = /^[\x20-\x7e]+$/.test(fileName)
    ? fileName
    : encodeURIComponent(fileName);
  const endpoint = getUploadEndpoint(baseUrl);

  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': mimeType,
        'X-File-Name': safeHeaderFileName,
        'User-Agent': `${CLI_NAME}-cli/${CLI_VERSION}`,
      },
      body: buffer,
    });
  } catch (err) {
    throw new CliError(`Network error reaching ${endpoint}: ${err.message}`, {
      code: 'NETWORK_ERROR',
    });
  }

  const rawBody = await response.text();
  let payload = null;
  if (rawBody.trim()) {
    try {
      payload = JSON.parse(rawBody);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const serverMessage =
      payload?.error?.message ||
      payload?.error ||
      payload?.message ||
      rawBody.trim().slice(0, 240) ||
      `HTTP ${response.status}`;

    if (response.status === 401 || response.status === 403) {
      throw new CliError(
        `Authentication failed (${response.status}): ${serverMessage}. Run "creativerush login --token cr_live_..." to configure a valid token.`,
        { code: 'UNAUTHORIZED', details: payload },
      );
    }
    throw new CliError(`Upload failed (HTTP ${response.status}): ${serverMessage}`, {
      code: `HTTP_${response.status}`,
      details: payload,
    });
  }

  if (!payload || typeof payload !== 'object') {
    throw new CliError(`Invalid JSON response from ${endpoint}.`, {
      code: 'INVALID_RESPONSE',
    });
  }

  if (payload.ok === false) {
    throw new CliError(String(payload.error || payload.message || 'Upload failed.'), {
      code: String(payload.code || 'UPLOAD_FAILED'),
      details: payload,
    });
  }

  return {
    data: payload,
    fileName,
    mimeType,
    sizeBytes: firstDefined(payload.sizeBytes, payload.bytes, buffer.length),
  };
}

/* -------------------------------------------------------------------------- */
/* Argument Parsing                                                           */
/* -------------------------------------------------------------------------- */

const BOOLEAN_FLAGS = new Set([
  'json',
  'help',
  'h',
  'version',
  'v',
  'no-verify',
  'product-only',
  'wait',
  'reveal',
]);

export function parseArgs(argv) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i]);
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const body = arg.slice(2);
      const eqIdx = body.indexOf('=');
      if (eqIdx !== -1) {
        const key = body.slice(0, eqIdx);
        const value = body.slice(eqIdx + 1);
        flags[key] = value;
      } else if (BOOLEAN_FLAGS.has(body)) {
        flags[body] = true;
      } else {
        const next = argv[i + 1];
        if (next === undefined || (String(next).startsWith('--') && !/^-\d/.test(String(next)))) {
          throw new CliError(`Flag --${body} requires a value.`, {
            code: 'MISSING_FLAG_VALUE',
            exitCode: 2,
          });
        }
        flags[body] = String(next);
        i += 1;
      }
      continue;
    }
    if (arg.startsWith('-') && arg.length === 2) {
      const shortKey = arg.slice(1);
      if (shortKey === 'h') flags.help = true;
      else if (shortKey === 'v') flags.version = true;
      else if (shortKey === 'o') {
        const next = argv[i + 1];
        if (next === undefined) {
          throw new CliError('Flag -o requires a file path.', {
            code: 'MISSING_FLAG_VALUE',
            exitCode: 2,
          });
        }
        flags.out = String(next);
        i += 1;
      } else {
        throw new CliError(`Unknown short flag: ${arg}`, {
          code: 'UNKNOWN_FLAG',
          exitCode: 2,
        });
      }
      continue;
    }
    positionals.push(arg);
  }

  return { command: positionals[0] || '', args: positionals.slice(1), flags };
}

function parsePositiveInt(raw, flagName) {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    throw new CliError(`Flag --${flagName} must be a positive integer (got "${raw}").`, {
      code: 'INVALID_NUMBER',
      exitCode: 2,
    });
  }
  return num;
}

/* -------------------------------------------------------------------------- */
/* Formatting Helpers                                                         */
/* -------------------------------------------------------------------------- */

function formatTable(columns, rows) {
  const widths = columns.map((col) => {
    const headerLen = col.label.length;
    const maxRowLen = rows.reduce((max, row) => {
      const cell = String(col.get(row) ?? '');
      return Math.max(max, cell.length);
    }, 0);
    return Math.min(col.maxWidth || 48, Math.max(headerLen, maxRowLen));
  });

  const clip = (text, width) => {
    const s = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (s.length <= width) return s.padEnd(width, ' ');
    return `${s.slice(0, Math.max(1, width - 1))}…`;
  };

  const headerLine = columns.map((col, idx) => clip(col.label, widths[idx])).join('  ');
  const dividerLine = widths.map((w) => '-'.repeat(w)).join('  ');
  const bodyLines = rows.map((row) =>
    columns.map((col, idx) => clip(col.get(row), widths[idx])).join('  '),
  );

  return [headerLine, dividerLine, ...bodyLines].join('\n');
}

function firstDefined(...values) {
  for (const v of values) {
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return null;
}

function extractStatus(data) {
  const raw = firstDefined(
    data?.status,
    data?.production?.status,
    data?.preview?.status,
    data?.state,
  );
  return raw ? String(raw).toLowerCase() : 'unknown';
}

function extractDownloadUrl(data) {
  return firstDefined(
    data?.downloadUrl,
    data?.videoUrl,
    data?.mp4Url,
    data?.resultUrl,
    data?.url,
    data?.production?.downloadUrl,
    data?.production?.videoUrl,
    data?.render?.downloadUrl,
  );
}

function extractProjectId(data) {
  return firstDefined(
    data?.projectId,
    data?.project?.id,
    data?.preview?.projectId,
    data?.production?.projectId,
    data?.id,
  );
}

function extractProductionId(data) {
  return firstDefined(data?.productionId, data?.production?.id);
}

/* -------------------------------------------------------------------------- */
/* MCP Client Config Generator                                                */
/* -------------------------------------------------------------------------- */

export function buildMcpConfig({
  client = 'claude',
  baseUrl = DEFAULT_API_URL,
  token = '',
  reveal = false,
} = {}) {
  const normalizedClient = String(client || 'claude').trim().toLowerCase();
  const canonicalClient = normalizedClient === 'claude-desktop' ? 'claude' : normalizedClient;
  const supported = ['claude', 'cursor', 'claude-code', 'chatgpt', 'generic'];
  if (!supported.includes(canonicalClient)) {
    throw new CliError(
      `Unsupported MCP client "${client}". Choose one of: ${supported.join(', ')}.`,
      { code: 'INVALID_CLIENT', exitCode: 2 },
    );
  }

  const mcpUrl = getMcpEndpoint(baseUrl);
  const hasToken = Boolean(String(token || '').trim());
  const redacted = hasToken && !reveal;
  const displayToken = !hasToken
    ? TOKEN_PLACEHOLDER
    : reveal
      ? String(token).trim()
      : redactToken(token);

  if (canonicalClient === 'claude-code') {
    const command = `claude mcp add --transport http creativerush ${mcpUrl} --header "Authorization: Bearer ${displayToken}"`;
    return {
      client: canonicalClient,
      url: mcpUrl,
      transport: 'http',
      hasToken,
      redacted,
      command,
      outputText: `${command}\n`,
    };
  }

  let configObject;
  if (canonicalClient === 'claude') {
    configObject = {
      mcpServers: {
        creativerush: {
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${displayToken}`,
          },
        },
      },
    };
  } else if (canonicalClient === 'cursor') {
    configObject = {
      mcpServers: {
        creativerush: {
          type: 'http',
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${displayToken}`,
          },
        },
      },
    };
  } else if (canonicalClient === 'chatgpt') {
    configObject = {
      name: 'CreativeRush AI',
      description: 'Generate 1-minute vertical ads, voiceovers, storyboards, and rendered MP4s.',
      url: mcpUrl,
      authentication: {
        type: 'bearer',
        token: displayToken,
      },
    };
  } else {
    configObject = {
      mcpServers: {
        creativerush: {
          transport: 'streamable-http',
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${displayToken}`,
          },
        },
      },
    };
  }

  return {
    client: canonicalClient,
    url: mcpUrl,
    transport: 'streamable-http',
    hasToken,
    redacted,
    config: configObject,
    outputText: `${JSON.stringify(configObject, null, 2)}\n`,
  };
}

/* -------------------------------------------------------------------------- */
/* Help Text                                                                  */
/* -------------------------------------------------------------------------- */

function getHelpText() {
  return `${PACKAGE_NAME} v${CLI_VERSION} — Official CreativeRush AI CLI

Usage:
  creativerush <command> [options]

Authentication & Account:
  login --token <cr_live_...> [--url <baseUrl>] [--no-verify]
      Save API token (0600 perms) and verify connectivity
  logout
      Remove saved API token from local config
  balance | whoami
      Show available/reserved video seconds and voice clone quota

Catalog (works without login):
  formats [--category <cat>] [--product-only]
      List all 13 proven Meta Ad Library creative formats
  voices [--tag <tag>] [--gender <gender>]
      List verified LATAM voices
  styles
      List all 8 Meta Safe Zone editing styles

Media & Production Pipeline:
  upload <local-file>
      Upload local image/video/audio asset (jpg, png, webp, mp4, mov, webm, wav, mp3, m4a)
  preview --brief "<text>" [--product <file-or-path>] [--format <format-id>]
          [--voice latam_ugc_chica_mx] [--style hormozi_bold]
          [--seconds 45] [--aspect 9:16] [--scenes-file scenes.json]
          [--hook "..."] [--wait]
      Create storyboard + voiceover preview (auto-uploads local --product file)
  render <project-id> [--wait] [--out <file.mp4>]
      Start MP4 video render (optional --wait and download to --out)
  status <project-id> [--production-id <id>]
      Check preview or production status

MCP Integration:
  mcp-config [--client claude|cursor|claude-code|chatgpt|generic] [--reveal]
      Print ready-to-use MCP config or "claude mcp add" command

Global Options:
  --json               Output machine-readable JSON (for agents & scripts)
  --url <baseUrl>      Override API base URL (default: ${DEFAULT_API_URL})
  -v, --version        Print CLI version
  -h, --help           Show this help message

Environment Variables:
  CREATIVERUSH_API_TOKEN   API token override (cr_live_...)
  CREATIVERUSH_API_URL     API base URL override (default: ${DEFAULT_API_URL})
  CREATIVERUSH_CONFIG_DIR  Config directory override (default: ~/.config/creativerush)
`;
}

/* -------------------------------------------------------------------------- */
/* Polling & File Download Helpers                                            */
/* -------------------------------------------------------------------------- */

async function pollProductionStatus({
  baseUrl,
  token,
  projectId,
  productionId = null,
  readyStatuses,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  timeoutSec = DEFAULT_POLL_TIMEOUT_SEC,
  fetchImpl,
  sleep,
  onProgress,
}) {
  const deadline = Date.now() + timeoutSec * 1000;
  let attempt = 0;

  while (true) {
    attempt += 1;
    const args = { projectId };
    if (productionId) args.productionId = productionId;
    const statusData = await callMcpTool({
      baseUrl,
      token,
      toolName: 'get_production_status',
      args,
      fetchImpl,
    });
    const status = extractStatus(statusData);
    const stage = firstDefined(statusData?.stage, statusData?.production?.stage);

    if (typeof onProgress === 'function') {
      onProgress({ attempt, status, stage, data: statusData });
    }

    if (readyStatuses.has(status)) {
      return statusData;
    }
    if (TERMINAL_ERROR_STATUSES.has(status)) {
      const reason =
        firstDefined(
          statusData?.error,
          statusData?.production?.error,
          statusData?.message,
        ) || `Production ended with status "${status}".`;
      throw new CliError(String(reason), {
        code: 'PRODUCTION_FAILED',
        details: statusData,
      });
    }
    if (Date.now() >= deadline) {
      throw new CliError(
        `Timed out waiting for project ${projectId} after ${timeoutSec}s (last status: ${status}).`,
        { code: 'POLL_TIMEOUT', details: statusData },
      );
    }
    await sleep(pollIntervalMs);
  }
}

async function downloadFile({ url, outPath, cwd, fetchImpl }) {
  const resolvedOut = path.resolve(cwd, outPath);
  const res = await fetchImpl(url, { method: 'GET' });
  if (!res.ok) {
    throw new CliError(`Failed to download video (HTTP ${res.status}) from ${url}.`, {
      code: 'DOWNLOAD_FAILED',
    });
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
  fs.writeFileSync(resolvedOut, buffer);
  return { outPath: resolvedOut, bytes: buffer.length };
}

/* -------------------------------------------------------------------------- */
/* Command Handlers                                                           */
/* -------------------------------------------------------------------------- */

function requireAuth(auth) {
  if (!auth.token) {
    throw new CliError(
      'Not logged in. Run "creativerush login --token cr_live_..." or set CREATIVERUSH_API_TOKEN.',
      { code: 'AUTH_REQUIRED', exitCode: 1 },
    );
  }
}

async function handleLogin({ args, flags, env, fetchImpl, emit }) {
  const token = String(flags.token || args[0] || '').trim();
  if (!token) {
    throw new CliError('Missing token. Usage: creativerush login --token <cr_live_...>', {
      code: 'MISSING_TOKEN',
      exitCode: 2,
    });
  }
  const existing = readConfig(env);
  const baseUrl = normalizeBaseUrl(
    flags.url || env?.CREATIVERUSH_API_URL || existing.apiUrl || DEFAULT_API_URL,
  );

  let account = null;
  let verified = false;
  if (!flags['no-verify']) {
    account = await callMcpTool({
      baseUrl,
      token,
      toolName: 'get_account_balance',
      args: {},
      fetchImpl,
    });
    verified = true;
  }

  const configPath = writeConfig({ ...existing, token, apiUrl: baseUrl }, env);
  const result = {
    ok: true,
    verified,
    apiUrl: baseUrl,
    token: redactToken(token),
    configPath,
    permissions: '0600',
    ...(account ? { account } : {}),
  };

  const lines = [
    `Logged in to CreativeRush (${baseUrl})`,
    `  Token:   ${redactToken(token)}`,
    `  Config:  ${configPath} (mode 0600)`,
    `  Status:  ${verified ? 'Verified via get_account_balance' : 'Saved (--no-verify)'}`,
  ];
  const avail = firstDefined(
    account?.videoSeconds?.available,
    account?.seconds?.available,
    account?.available,
    account?.availableSeconds,
  );
  if (avail != null) {
    lines.push(`  Balance: ${avail}s available`);
  }
  emit(result, `${lines.join('\n')}\n`);
}

async function handleLogout({ env, emit }) {
  const { configPath, hadToken } = clearConfigToken(env);
  emit(
    { ok: true, loggedOut: true, hadToken, configPath },
    hadToken
      ? `Cleared CreativeRush API token from ${configPath}.\n`
      : `No stored token found (${configPath}). Already logged out.\n`,
  );
}

async function handleBalance({ auth, fetchImpl, emit }) {
  requireAuth(auth);
  const data = await callMcpTool({
    baseUrl: auth.baseUrl,
    token: auth.token,
    toolName: 'get_account_balance',
    args: {},
    fetchImpl,
  });

  const secondsObj =
    data?.videoSeconds && typeof data.videoSeconds === 'object'
      ? data.videoSeconds
      : data?.seconds && typeof data.seconds === 'object'
        ? data.seconds
        : data;
  const available = firstDefined(
    secondsObj?.available,
    secondsObj?.availableSeconds,
    data?.availableSeconds,
    0,
  );
  const reserved = firstDefined(
    secondsObj?.reserved,
    secondsObj?.reservedSeconds,
    data?.reservedSeconds,
    0,
  );
  const voiceQuota =
    data?.voiceClones || data?.voiceCloneQuota || data?.voice_clones || data?.clones || null;
  const email = firstDefined(data?.email, data?.user?.email, data?.account?.email);
  const userId = firstDefined(data?.userId, data?.user?.id, data?.account?.id);

  const lines = ['CreativeRush Account Balance'];
  if (email) lines.push(`  Account:          ${email}`);
  else if (userId) lines.push(`  User ID:          ${userId}`);
  lines.push(`  Available Video:  ${available}s`);
  lines.push(`  Reserved Video:   ${reserved}s`);
  if (voiceQuota && typeof voiceQuota === 'object') {
    const used = firstDefined(voiceQuota.used, voiceQuota.count, 0);
    const limit = firstDefined(voiceQuota.limit, voiceQuota.max, voiceQuota.quota, '—');
    const remaining = firstDefined(
      voiceQuota.remaining,
      typeof limit === 'number' && typeof used === 'number' ? Math.max(0, limit - used) : null,
    );
    lines.push(
      `  Voice Clones:     ${used}/${limit}${remaining != null ? ` (${remaining} remaining)` : ''}`,
    );
  } else if (data?.voiceClonesQuota != null) {
    lines.push(`  Voice Clones:     ${data.voiceClonesQuota} quota`);
  } else if (data?.voiceCloneRemaining != null) {
    lines.push(`  Voice Clones:     ${data.voiceCloneRemaining} remaining`);
  }
  if (Array.isArray(data?.recentProjects) && data.recentProjects.length > 0) {
    lines.push(`  Recent Projects:  ${data.recentProjects.length}`);
  }

  emit(data, `${lines.join('\n')}\n`);
}

async function handleVoices({ flags, auth, fetchImpl, emit }) {
  const toolArgs = {};
  if (flags.tag) toolArgs.tag = String(flags.tag);
  if (flags.gender) toolArgs.gender = String(flags.gender);

  const data = await callMcpTool({
    baseUrl: auth.baseUrl,
    token: auth.token,
    toolName: 'list_voices',
    args: toolArgs,
    fetchImpl,
  });

  const voices = Array.isArray(data) ? data : data?.voices || data?.items || [];
  if (!voices.length) {
    emit(data, 'No voices matched the given filters.\n');
    return;
  }

  const table = formatTable(
    [
      { label: 'ID', get: (v) => v.id || v.voiceId || '', maxWidth: 26 },
      { label: 'NAME', get: (v) => v.name || v.label || '', maxWidth: 20 },
      { label: 'GENDER', get: (v) => v.gender || '—', maxWidth: 10 },
      { label: 'ACCENT', get: (v) => v.accent || '—', maxWidth: 10 },
      {
        label: 'TAGS',
        get: (v) =>
          Array.isArray(v.bestFor)
            ? v.bestFor.join(', ')
            : Array.isArray(v.tags)
              ? v.tags.join(', ')
              : '',
        maxWidth: 32,
      },
      { label: 'TONE', get: (v) => v.tone || v.description || '', maxWidth: 36 },
    ],
    voices,
  );
  emit(data, `${table}\n`);
}

async function handleStyles({ auth, fetchImpl, emit }) {
  const data = await callMcpTool({
    baseUrl: auth.baseUrl,
    token: auth.token,
    toolName: 'list_editing_styles',
    args: {},
    fetchImpl,
  });

  const styles = Array.isArray(data)
    ? data
    : data?.styles || data?.presets || data?.editingStyles || [];
  if (!styles.length) {
    emit(data, 'No editing styles returned.\n');
    return;
  }

  const table = formatTable(
    [
      { label: 'ID', get: (s) => s.presetId || s.id || '', maxWidth: 24 },
      { label: 'NAME', get: (s) => s.name || '', maxWidth: 28 },
      {
        label: 'RHYTHM',
        get: (s) => s.pacing?.cutRhythm || s.cutRhythm || '—',
        maxWidth: 18,
      },
      {
        label: 'COLOR LOOK',
        get: (s) => s.colorLook || '—',
        maxWidth: 22,
      },
      {
        label: 'SUBTITLES',
        get: (s) => {
          const sub = s.subtitleStyle || {};
          const pos = sub.position || s.subtitlePosition || '—';
          const anim = sub.animation || s.animation || '';
          return anim ? `${pos} (${anim})` : pos;
        },
        maxWidth: 20,
      },
    ],
    styles,
  );
  emit(data, `${table}\n`);
}

async function handleFormats({ flags, auth, fetchImpl, emit }) {
  const toolArgs = {};
  if (flags.category) toolArgs.category = String(flags.category);
  if (flags['product-only']) toolArgs.hasProduct = true;

  const data = await callMcpTool({
    baseUrl: auth.baseUrl,
    token: auth.token,
    toolName: 'list_ad_formats',
    args: toolArgs,
    fetchImpl,
  });

  const formats = Array.isArray(data)
    ? data
    : data?.formats || data?.adFormats || data?.items || [];
  if (!formats.length) {
    emit(data, 'No ad formats matched the given filters.\n');
    return;
  }

  const table = formatTable(
    [
      { label: 'ID', get: (f) => f.id || f.formatId || f.adFormatId || '', maxWidth: 32 },
      { label: 'NAME', get: (f) => f.name || f.title || f.label || '', maxWidth: 30 },
      { label: 'CATEGORY', get: (f) => f.category || f.niche || '—', maxWidth: 18 },
      {
        label: 'STYLE',
        get: (f) =>
          f.recommendedEditingStyle ||
          f.editingStyleId ||
          f.defaultStyle ||
          f.recommendedStyle ||
          f.style ||
          f.styleId ||
          '—',
        maxWidth: 24,
      },
      {
        label: 'VOICE',
        get: (f) => f.recommendedVoice || f.voiceId || f.defaultVoice || f.voice || '—',
        maxWidth: 24,
      },
      {
        label: 'ENGINE',
        get: (f) =>
          f.recommendedImageEngine ||
          f.engine ||
          f.videoEngine ||
          f.renderEngine ||
          f.recommendedEngine ||
          f.model ||
          '—',
        maxWidth: 20,
      },
    ],
    formats,
  );
  emit(data, `${table}\n`);
}

async function handleUpload({ args, flags, auth, fetchImpl, cwd, emit }) {
  requireAuth(auth);
  const filePath = String(args[0] || flags.file || '').trim();
  if (!filePath) {
    throw new CliError('Missing <local-file>. Usage: creativerush upload <local-file>', {
      code: 'MISSING_ARGUMENT',
      exitCode: 2,
    });
  }

  const uploaded = await uploadLocalFile({
    baseUrl: auth.baseUrl,
    token: auth.token,
    filePath,
    cwd,
    fetchImpl,
  });
  const data = uploaded.data;
  const uploadId = firstDefined(data?.uploadId, data?.id, '—');
  const kind = firstDefined(data?.kind, uploaded.mimeType.split('/')[0], '—');
  const bucket = firstDefined(data?.bucket, '—');
  const storagePath = firstDefined(data?.storagePath, data?.path, '—');
  const sizeBytes = firstDefined(data?.sizeBytes, data?.bytes, uploaded.sizeBytes);
  const signedUrl = firstDefined(data?.signedUrl, data?.url);

  const lines = [
    'CreativeRush Media Upload',
    `  Upload ID:     ${uploadId}`,
    `  Kind:          ${kind}`,
    `  Bucket:        ${bucket}`,
    `  Storage Path:  ${storagePath}`,
    `  Size:          ${sizeBytes} bytes`,
  ];
  if (signedUrl) lines.push(`  Signed URL:    ${signedUrl}`);

  emit(data, `${lines.join('\n')}\n`);
}

async function handlePreview({ flags, auth, fetchImpl, sleep, cwd, stderr, emit }) {
  requireAuth(auth);
  const brief = String(flags.brief || '').trim();
  let scenes = null;
  if (flags['scenes-file']) {
    const scenesPath = path.resolve(cwd, String(flags['scenes-file']));
    let raw;
    try {
      raw = fs.readFileSync(scenesPath, 'utf8');
    } catch (err) {
      throw new CliError(`Could not read scenes file ${scenesPath}: ${err.message}`, {
        code: 'SCENES_FILE_ERROR',
        exitCode: 2,
      });
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new CliError(`Invalid JSON in scenes file ${scenesPath}: ${err.message}`, {
        code: 'SCENES_JSON_ERROR',
        exitCode: 2,
      });
    }
    scenes = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.scenes) ? parsed.scenes : null;
    if (!scenes) {
      throw new CliError(
        `Scenes file ${scenesPath} must contain a JSON array or an object with a "scenes" array.`,
        { code: 'SCENES_JSON_ERROR', exitCode: 2 },
      );
    }
  }

  if (!brief && !scenes) {
    throw new CliError(
      'Missing --brief "<text>". Usage: creativerush preview --brief "..." [--product <file-or-path>] [--format <id>] [--voice ...] [--style ...] [--seconds 45] [--wait]',
      { code: 'MISSING_ARGUMENT', exitCode: 2 },
    );
  }

  const toolArgs = {};
  if (brief) toolArgs.brief = brief;
  if (flags.format) toolArgs.adFormatId = String(flags.format);
  if (flags.voice) toolArgs.voiceId = String(flags.voice);
  if (flags.style) toolArgs.editingStyleId = String(flags.style);
  if (flags['style-module']) toolArgs.styleModule = String(flags['style-module']);
  if (flags.seconds != null) toolArgs.targetSeconds = parsePositiveInt(flags.seconds, 'seconds');
  if (flags.aspect) toolArgs.aspectRatio = String(flags.aspect);
  if (flags.hook) toolArgs.hookBanner = String(flags.hook);
  if (scenes) toolArgs.presetScenes = scenes;

  let uploadedProduct = null;
  if (flags.product) {
    const productInput = String(flags.product).trim();
    if (productInput) {
      if (isExistingLocalFile(productInput, cwd)) {
        const resolvedProduct = path.resolve(cwd, productInput);
        const mimeType = detectMimeType(resolvedProduct);
        stderr.write(
          `[preview] uploading local product asset ${path.basename(resolvedProduct)} (${mimeType})...\n`,
        );
        const uploaded = await uploadLocalFile({
          baseUrl: auth.baseUrl,
          token: auth.token,
          filePath: productInput,
          cwd,
          fetchImpl,
        });
        const uploadedStoragePath = firstDefined(uploaded.data?.storagePath, uploaded.data?.path);
        if (!uploadedStoragePath) {
          throw new CliError('Upload succeeded but response did not include a storagePath.', {
            code: 'UPLOAD_MISSING_PATH',
            details: uploaded.data,
          });
        }
        stderr.write(`[preview] uploaded product asset -> ${uploadedStoragePath}\n`);
        toolArgs.productAssetPath = uploadedStoragePath;
        uploadedProduct = uploaded.data;
      } else {
        toolArgs.productAssetPath = productInput;
      }
    }
  }

  let result = await callMcpTool({
    baseUrl: auth.baseUrl,
    token: auth.token,
    toolName: 'create_ad_preview',
    args: toolArgs,
    fetchImpl,
  });

  const projectId = extractProjectId(result);
  const productionId = extractProductionId(result);

  if (flags.wait) {
    const currentStatus = extractStatus(result);
    if (!PREVIEW_READY_STATUSES.has(currentStatus)) {
      if (!projectId) {
        throw new CliError('Cannot --wait: preview response did not include a projectId.', {
          code: 'MISSING_PROJECT_ID',
          details: result,
        });
      }
      const pollIntervalMs =
        flags['poll-interval'] != null
          ? parsePositiveInt(flags['poll-interval'], 'poll-interval')
          : DEFAULT_POLL_INTERVAL_MS;
      const timeoutSec =
        flags.timeout != null
          ? parsePositiveInt(flags.timeout, 'timeout')
          : DEFAULT_POLL_TIMEOUT_SEC;

      const finalStatus = await pollProductionStatus({
        baseUrl: auth.baseUrl,
        token: auth.token,
        projectId,
        productionId,
        readyStatuses: PREVIEW_READY_STATUSES,
        pollIntervalMs,
        timeoutSec,
        fetchImpl,
        sleep,
        onProgress: ({ attempt, status, stage }) => {
          stderr.write(
            `[preview ${projectId}] poll #${attempt}: status=${status}${stage ? ` stage=${stage}` : ''}\n`,
          );
        },
      });
      result = {
        ...result,
        ...finalStatus,
        projectId,
      };
    }
  }

  if (uploadedProduct && !result.uploadedProduct) {
    result = { ...result, uploadedProduct };
  }

  const status = extractStatus(result);
  const sceneCount = Array.isArray(result?.scenes)
    ? result.scenes.length
    : Array.isArray(result?.preview?.scenes)
      ? result.preview.scenes.length
      : null;
  const audioUrl = firstDefined(result?.audioUrl, result?.preview?.audioUrl);

  const lines = [
    'CreativeRush Ad Preview',
    `  Project ID:  ${projectId || '—'}`,
    `  Status:      ${status}`,
  ];
  if (toolArgs.adFormatId) lines.push(`  Format:      ${toolArgs.adFormatId}`);
  if (toolArgs.productAssetPath) lines.push(`  Product:     ${toolArgs.productAssetPath}`);
  if (sceneCount != null) lines.push(`  Scenes:      ${sceneCount}`);
  if (audioUrl) lines.push(`  Audio URL:   ${audioUrl}`);
  if (projectId) {
    lines.push(`  Next Step:   creativerush render ${projectId} --wait --out ad.mp4`);
  }

  emit(result, `${lines.join('\n')}\n`);
}

async function handleRender({ args, flags, auth, fetchImpl, sleep, cwd, stderr, emit }) {
  requireAuth(auth);
  const projectId = String(args[0] || flags.project || '').trim();
  if (!projectId) {
    throw new CliError('Missing <project-id>. Usage: creativerush render <project-id> [--wait] [--out file.mp4]', {
      code: 'MISSING_ARGUMENT',
      exitCode: 2,
    });
  }

  const renderArgs = { projectId };
  if (flags.style) renderArgs.editingStyleId = String(flags.style);

  let result = await callMcpTool({
    baseUrl: auth.baseUrl,
    token: auth.token,
    toolName: 'render_ad_video',
    args: renderArgs,
    fetchImpl,
  });

  const productionId = extractProductionId(result);
  const shouldWait = Boolean(flags.wait || flags.out);

  if (shouldWait) {
    const currentStatus = extractStatus(result);
    if (!RENDER_READY_STATUSES.has(currentStatus) || !extractDownloadUrl(result)) {
      const pollIntervalMs =
        flags['poll-interval'] != null
          ? parsePositiveInt(flags['poll-interval'], 'poll-interval')
          : DEFAULT_POLL_INTERVAL_MS;
      const timeoutSec =
        flags.timeout != null
          ? parsePositiveInt(flags.timeout, 'timeout')
          : DEFAULT_POLL_TIMEOUT_SEC;

      const finalStatus = await pollProductionStatus({
        baseUrl: auth.baseUrl,
        token: auth.token,
        projectId,
        productionId,
        readyStatuses: RENDER_READY_STATUSES,
        pollIntervalMs,
        timeoutSec,
        fetchImpl,
        sleep,
        onProgress: ({ attempt, status, stage }) => {
          stderr.write(
            `[render ${projectId}] poll #${attempt}: status=${status}${stage ? ` stage=${stage}` : ''}\n`,
          );
        },
      });
      result = {
        ...result,
        ...finalStatus,
        projectId,
      };
    }
  }

  const downloadUrl = extractDownloadUrl(result);
  let downloaded = null;
  if (flags.out) {
    if (!downloadUrl) {
      throw new CliError(
        `Render completed for ${projectId} but no signed MP4 downloadUrl was returned.`,
        { code: 'MISSING_DOWNLOAD_URL', details: result },
      );
    }
    downloaded = await downloadFile({
      url: downloadUrl,
      outPath: String(flags.out),
      cwd,
      fetchImpl,
    });
    result = {
      ...result,
      downloadedFile: downloaded.outPath,
      downloadedBytes: downloaded.bytes,
    };
  }

  const status = extractStatus(result);
  const lines = [
    'CreativeRush Video Render',
    `  Project ID:     ${projectId}`,
    `  Status:         ${status}`,
  ];
  if (productionId) lines.push(`  Production ID:  ${productionId}`);
  if (downloadUrl) lines.push(`  MP4 URL:        ${downloadUrl}`);
  if (downloaded) {
    lines.push(`  Saved To:       ${downloaded.outPath} (${downloaded.bytes} bytes)`);
  }

  emit(result, `${lines.join('\n')}\n`);
}

async function handleStatus({ args, flags, auth, fetchImpl, emit }) {
  requireAuth(auth);
  const projectId = String(args[0] || flags.project || '').trim();
  if (!projectId) {
    throw new CliError('Missing <project-id>. Usage: creativerush status <project-id> [--production-id <id>]', {
      code: 'MISSING_ARGUMENT',
      exitCode: 2,
    });
  }

  const toolArgs = { projectId };
  if (flags['production-id']) {
    toolArgs.productionId = String(flags['production-id']);
  }

  const data = await callMcpTool({
    baseUrl: auth.baseUrl,
    token: auth.token,
    toolName: 'get_production_status',
    args: toolArgs,
    fetchImpl,
  });

  const status = extractStatus(data);
  const stage = firstDefined(data?.stage, data?.production?.stage);
  const downloadUrl = extractDownloadUrl(data);
  const completedSteps = firstDefined(data?.completedSteps, data?.production?.completedSteps);
  const errorText = firstDefined(data?.error, data?.production?.error);

  const lines = [
    'CreativeRush Production Status',
    `  Project ID:  ${projectId}`,
    `  Status:      ${status}`,
  ];
  if (stage) lines.push(`  Stage:       ${stage}`);
  if (completedSteps != null) lines.push(`  Steps Done:  ${completedSteps}`);
  if (downloadUrl) lines.push(`  MP4 URL:     ${downloadUrl}`);
  if (errorText) lines.push(`  Error:       ${errorText}`);

  emit(data, `${lines.join('\n')}\n`);
}

async function handleMcpConfig({ flags, auth, stderr, emit }) {
  const client = String(flags.client || 'claude');
  const reveal = Boolean(flags.reveal);
  const built = buildMcpConfig({
    client,
    baseUrl: auth.baseUrl,
    token: auth.token,
    reveal,
  });

  if (built.redacted && !flags.json) {
    stderr.write('Note: API token is redacted. Pass --reveal to print the full token.\n');
  } else if (!built.hasToken && !flags.json) {
    stderr.write(
      'Note: No API token configured yet. Run "creativerush login --token cr_live_..." or replace the placeholder.\n',
    );
  }

  const jsonPayload = {
    client: built.client,
    url: built.url,
    transport: built.transport,
    redacted: built.redacted,
    hasToken: built.hasToken,
    ...(built.command ? { command: built.command } : { config: built.config }),
  };

  emit(jsonPayload, built.outputText);
}

/* -------------------------------------------------------------------------- */
/* Main Entrypoint                                                            */
/* -------------------------------------------------------------------------- */

export async function runCli(
  argv = process.argv.slice(2),
  {
    fetchImpl = globalThis.fetch,
    env = process.env,
    stdout = process.stdout,
    stderr = process.stderr,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    cwd = process.cwd(),
  } = {},
) {
  let jsonMode = false;

  try {
    const parsed = parseArgs(argv);
    const { command, args, flags } = parsed;
    jsonMode = Boolean(flags.json);

    const emit = (data, humanText) => {
      if (jsonMode) {
        stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      } else {
        stdout.write(humanText);
      }
    };

    if (flags.version || command === 'version') {
      emit(
        { name: PACKAGE_NAME, cli: CLI_NAME, version: CLI_VERSION },
        `${CLI_VERSION}\n`,
      );
      return 0;
    }

    if (flags.help || !command || command === 'help') {
      emit(
        {
          name: PACKAGE_NAME,
          version: CLI_VERSION,
          commands: [
            'login',
            'logout',
            'balance',
            'whoami',
            'formats',
            'voices',
            'styles',
            'upload',
            'preview',
            'render',
            'status',
            'mcp-config',
          ],
        },
        getHelpText(),
      );
      return 0;
    }

    const auth = resolveRuntimeAuth({
      env,
      urlFlag: flags.url || null,
    });

    switch (command) {
      case 'login':
        await handleLogin({ args, flags, env, fetchImpl, emit });
        return 0;
      case 'logout':
        await handleLogout({ env, emit });
        return 0;
      case 'balance':
      case 'whoami':
        await handleBalance({ auth, fetchImpl, emit });
        return 0;
      case 'formats':
        await handleFormats({ flags, auth, fetchImpl, emit });
        return 0;
      case 'voices':
        await handleVoices({ flags, auth, fetchImpl, emit });
        return 0;
      case 'styles':
        await handleStyles({ auth, fetchImpl, emit });
        return 0;
      case 'upload':
        await handleUpload({ args, flags, auth, fetchImpl, cwd, emit });
        return 0;
      case 'preview':
        await handlePreview({ flags, auth, fetchImpl, sleep, cwd, stderr, emit });
        return 0;
      case 'render':
        await handleRender({ args, flags, auth, fetchImpl, sleep, cwd, stderr, emit });
        return 0;
      case 'status':
        await handleStatus({ args, flags, auth, fetchImpl, emit });
        return 0;
      case 'mcp-config':
        await handleMcpConfig({ flags, auth, stderr, emit });
        return 0;
      default:
        throw new CliError(
          `Unknown command "${command}". Run "creativerush --help" to see available commands.`,
          { code: 'UNKNOWN_COMMAND', exitCode: 2 },
        );
    }
  } catch (err) {
    const cliErr =
      err instanceof CliError
        ? err
        : new CliError(err?.message || String(err), { code: 'UNEXPECTED_ERROR', exitCode: 1 });

    if (jsonMode) {
      stderr.write(
        `${JSON.stringify(
          {
            ok: false,
            code: cliErr.code,
            error: cliErr.message,
            ...(cliErr.details ? { details: cliErr.details } : {}),
          },
          null,
          2,
        )}\n`,
      );
    } else {
      stderr.write(`Error [${cliErr.code}]: ${cliErr.message}\n`);
    }
    return cliErr.exitCode || 1;
  }
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    const resolvedEntry = fs.realpathSync(process.argv[1]);
    return import.meta.url === pathToFileURL(resolvedEntry).href;
  } catch {
    return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  }
}

if (isDirectExecution()) {
  const exitCode = await runCli(process.argv.slice(2));
  process.exitCode = exitCode;
}
