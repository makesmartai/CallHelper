export interface LevelStats {
  rms: number;
  peak: number;
}

export function pcmLevel(buffer: ArrayBuffer): LevelStats {
  const samples = new Int16Array(buffer, 0, Math.floor(buffer.byteLength / 2));
  if (samples.length === 0) return { rms: 0, peak: 0 };
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = Math.abs(samples[i]) / 32768;
    sum += v * v;
    if (v > peak) peak = v;
  }
  return { rms: Math.sqrt(sum / samples.length), peak };
}

export function levelToDb(value: number): number {
  return value <= 0 ? -Infinity : 20 * Math.log10(value);
}

export function levelFraction(rms: number): number {
  const db = levelToDb(rms);
  if (!Number.isFinite(db)) return 0;
  return Math.min(1, Math.max(0, (db + 60) / 54));
}

export function describeLevel(stats: LevelStats): string {
  if (stats.peak >= 0.99) return 'clipping';
  const f = levelFraction(stats.rms);
  if (f < 0.1) return 'silent';
  if (f < 0.35) return 'low';
  return 'good';
}

export type MicTestVerdict = 'no_signal' | 'too_quiet' | 'good' | 'clipping';

export interface MicTestSummary {
  verdict: MicTestVerdict;
  peakMax: number;
  loudRms: number;
  clippedFrames: number;
  frames: number;
}

export const NO_SIGNAL_PEAK = 0.002;
export const QUIET_RMS = 0.015;
export const CLIP_PEAK = 0.99;

export function summarizeMicTest(samples: LevelStats[]): MicTestSummary {
  const frames = samples.length;
  const peakMax = samples.reduce((m, s) => Math.max(m, s.peak), 0);
  const sorted = samples.map((s) => s.rms).sort((a, b) => a - b);
  const loudRms = frames === 0 ? 0 : sorted[Math.min(frames - 1, Math.floor(frames * 0.9))];
  const clippedFrames = samples.filter((s) => s.peak >= CLIP_PEAK).length;

  let verdict: MicTestVerdict = 'good';
  if (frames === 0 || peakMax < NO_SIGNAL_PEAK) verdict = 'no_signal';
  else if (clippedFrames >= 2) verdict = 'clipping';
  else if (loudRms < QUIET_RMS) verdict = 'too_quiet';

  return { verdict, peakMax, loudRms, clippedFrames, frames };
}

export const MIC_VERDICT_TEXT: Record<MicTestVerdict, { title: string; advice: string }> = {
  no_signal: {
    title: 'No signal',
    advice:
      'The microphone is silent. Check that it is not muted, plugged in, and chosen in the Mic menu and in system settings.',
  },
  too_quiet: {
    title: 'Too quiet',
    advice: 'Speak closer to the microphone or raise the input volume in system sound settings.',
  },
  good: {
    title: 'Good',
    advice: 'The level looks healthy for transcription.',
  },
  clipping: {
    title: 'Clipping',
    advice: 'The input is too loud and distorts. Lower the input volume or move back from the microphone.',
  },
};
