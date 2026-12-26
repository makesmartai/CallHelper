export const ANALYSIS_INTERVALS_MS = [3000, 10000, 30000, 60000] as const;

export function normalizeInterval(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number.NaN;
  return (ANALYSIS_INTERVALS_MS as readonly number[]).includes(n) ? n : fallback;
}

export type WaitReason =
  | 'paused'
  | 'in_flight'
  | 'no_prompt'
  | 'backoff'
  | 'no_speech'
  | 'no_new_text'
  | 'more_text'
  | 'interval';

export interface AutoRunInput {
  source: 'tick' | 'silence';
  now: number;
  lastAutoRunAt: number;
  intervalMs: number;
  newChars: number;
  minChars: number;
  silenceQueued: boolean;
  paused: boolean;
  backoffUntil: number;
  hasPrompt: boolean;
  inFlight: boolean;
  transcriptEmpty: boolean;
}

export type AutoRunDecision =
  | { action: 'run' }
  | { action: 'queue' }
  | { action: 'skip'; reason: WaitReason };

export function decideAutoRun(i: AutoRunInput): AutoRunDecision {
  if (i.paused) return { action: 'skip', reason: 'paused' };
  if (i.inFlight) return { action: 'skip', reason: 'in_flight' };
  if (!i.hasPrompt) return { action: 'skip', reason: 'no_prompt' };
  if (i.backoffUntil > i.now) return { action: 'skip', reason: 'backoff' };
  if (i.transcriptEmpty) return { action: 'skip', reason: 'no_speech' };

  const gapOk = i.now - i.lastAutoRunAt >= i.intervalMs;

  if (i.source === 'silence') {
    if (i.newChars <= 0) return { action: 'skip', reason: 'no_new_text' };
    return gapOk ? { action: 'run' } : { action: 'queue' };
  }

  if (i.silenceQueued && i.newChars > 0 && gapOk) return { action: 'run' };
  if (i.newChars < i.minChars) return { action: 'skip', reason: 'more_text' };
  if (!gapOk) return { action: 'skip', reason: 'interval' };
  return { action: 'run' };
}
