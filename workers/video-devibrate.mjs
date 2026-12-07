import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Detects 12Hz / 2-frame ping-pong oscillation (A-B-A-B alternating bounce)
 * occasionally produced by distilled 8-step video diffusion models on rapid
 * overlapping motion (e.g., simultaneous camera push-in + hand/head movement).
 *
 * A frame t is oscillating when frame(t+2) is significantly closer to frame(t)
 * than frame(t+1) is: osc(t) = diff(t, t+1) - diff(t, t+2) > threshold.
 */
export function computeOscillationMetrics(rawGrayBuffer, width, height, threshold = 0.5) {
  const frameSize = width * height;
  const frameCount = Math.floor(rawGrayBuffer.length / frameSize);
  if (frameCount < 4) return { frameCount, vibFrames: 0, maxOsc: 0, needsFix: false };

  const diffAt = (aIdx, bIdx) => {
    const aOff = aIdx * frameSize;
    const bOff = bIdx * frameSize;
    let sum = 0;
    for (let p = 0; p < frameSize; p++) {
      sum += Math.abs(rawGrayBuffer[aOff + p] - rawGrayBuffer[bOff + p]);
    }
    return sum / frameSize;
  };

  let vibFrames = 0;
  let maxOsc = -Infinity;
  for (let i = 0; i < frameCount - 2; i++) {
    const d1 = diffAt(i, i + 1);
    const d2 = diffAt(i, i + 2);
    const osc12 = d1 - d2;
    if (osc12 > maxOsc) maxOsc = osc12;
    if (osc12 > threshold) vibFrames += 1;
    if (i < frameCount - 4) {
      // Also catch 6Hz (4-frame VAE temporal stride) oscillation: d(t, t+2) > d(t, t+4)
      const d4 = diffAt(i, i + 4);
      const osc6 = d2 - d4;
      if (osc6 > maxOsc) maxOsc = osc6;
      if (osc6 > threshold * 1.5) vibFrames += 1;
    }
  }

  const needsFix = vibFrames >= 3 || maxOsc >= 2.0;
  return {
    frameCount,
    vibFrames,
    maxOsc: Number(maxOsc.toFixed(3)),
    needsFix,
  };
}

export async function inspectClipVibration(inputPath, { width = 92, height = 164, ffmpegBin = 'ffmpeg' } = {}) {
  const { stdout } = await execFileAsync(
    ffmpegBin,
    ['-v', 'error', '-i', inputPath, '-vf', `scale=${width}:${height}`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
    { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
  );
  return computeOscillationMetrics(stdout, width, height);
}

/**
 * Eliminates both 12Hz (2-frame) and 6Hz (4-frame 3D causal VAE temporal stride)
 * ping-pong vibration at $0 GPU cost by extracting exact stride-4 latent keyframes
 * (6fps) and reconstructing 24fps intermediate frames via bidirectional AOBMC
 * optical-flow motion interpolation.
 */
export async function healClipVibrationIfNeeded(inputPath, outputPath, options = {}) {
  const { fps = 24, stride = 4, ffmpegBin = 'ffmpeg' } = options;
  const metrics = await inspectClipVibration(inputPath, { ffmpegBin });
  if (!metrics.needsFix) {
    return { healed: false, path: inputPath, before: metrics, after: metrics };
  }
  const keyFps = Math.max(4, Math.round(fps / stride));
  await execFileAsync(
    ffmpegBin,
    [
      '-y', '-i', inputPath,
      '-vf', `select='not(mod(n,${stride}))',setpts=N/${keyFps}/TB,minterpolate=fps=${fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1`,
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p',
      '-an',
      outputPath,
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  const after = await inspectClipVibration(outputPath, { ffmpegBin });
  return { healed: true, path: outputPath, before: metrics, after };
}
