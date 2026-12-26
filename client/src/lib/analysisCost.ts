import type { LlmLogEntry } from './types';

export const PRICES_AS_OF = '2026-12-26';

export interface ModelPrice {
  input: number;
  output: number;
}

export const MODEL_PRICES: Record<string, ModelPrice> = {
  'gpt-6.3-astra': { input: 8, output: 40 },
  'gpt-6.2-sol': { input: 2, output: 10 },
  'gpt-6.1-terra': { input: 1, output: 5 },
  'gpt-6-luna': { input: 0.1, output: 0.5 },
  'gpt-5.6-sol': { input: 5, output: 30 },
  'gpt-5.6-terra': { input: 2, output: 12 },
  'gpt-5.6-luna': { input: 0.2, output: 1.2 },
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'grok-4.7': { input: 2, output: 6 },
};

export function priceFor(model: string): ModelPrice | null {
  return MODEL_PRICES[model] ?? null;
}

export function callCost(model: string, promptTokens: number, completionTokens: number): number | null {
  const price = priceFor(model);
  if (!price) return null;
  return (promptTokens * price.input + completionTokens * price.output) / 1_000_000;
}

export interface SessionCostSummary {
  usd: number;
  calls: number;
  unpricedCalls: number;
  tokens: number;
}

export function sessionCost(entries: LlmLogEntry[], sessionId: string | null): SessionCostSummary {
  const summary: SessionCostSummary = { usd: 0, calls: 0, unpricedCalls: 0, tokens: 0 };
  if (!sessionId) return summary;
  for (const entry of entries) {
    if (entry.sessionId !== sessionId) continue;
    summary.calls += 1;
    summary.tokens += entry.totalTokens;
    const cost = callCost(entry.model, entry.promptTokens, entry.completionTokens);
    if (cost === null) summary.unpricedCalls += 1;
    else summary.usd += cost;
  }
  return summary;
}

export type HourlyProjection =
  | { kind: 'paused' }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'estimate'; usd: number; callsPerHour: number; basis: 'measured' | 'estimated' };

export interface ProjectionInput {
  entries: LlmLogEntry[];
  sessionId: string | null;
  model: string;
  intervalMs: number;
  paused: boolean;
  estimatedInputChars: number;
}

const MIN_MEASURED_CALLS = 3;
const ASSUMED_CALL_MS = 5000;
const ASSUMED_OUTPUT_TOKENS = 200;
const PROMPT_OVERHEAD_TOKENS = 60;

export function projectHourly(input: ProjectionInput): HourlyProjection {
  if (input.paused) return { kind: 'paused' };
  const price = priceFor(input.model);
  if (!price) return { kind: 'unavailable', reason: 'price unavailable for this model' };

  const live = input.entries.filter(
    (entry) => entry.sessionId === input.sessionId && entry.mode === 'copilot' && entry.totalTokens > 0
  );
  const measured = live.length >= MIN_MEASURED_CALLS;

  let avgIn: number;
  let avgOut: number;
  let avgMs: number;
  if (measured) {
    avgIn = live.reduce((n, e) => n + e.promptTokens, 0) / live.length;
    avgOut = live.reduce((n, e) => n + e.completionTokens, 0) / live.length;
    avgMs = live.reduce((n, e) => n + e.durationMs, 0) / live.length;
  } else {
    avgIn = input.estimatedInputChars / 4 + PROMPT_OVERHEAD_TOKENS;
    avgOut = ASSUMED_OUTPUT_TOKENS;
    avgMs = ASSUMED_CALL_MS;
  }

  const gapMs = Math.max(input.intervalMs, avgMs, 1000);
  const callsPerHour = 3_600_000 / gapMs;
  const usd = (callsPerHour * (avgIn * price.input + avgOut * price.output)) / 1_000_000;
  return { kind: 'estimate', usd, callsPerHour, basis: measured ? 'measured' : 'estimated' };
}

export function formatUsd(value: number): string {
  if (value < 0.01) return `$${value.toFixed(4)}`;
  if (value < 1) return `$${value.toFixed(3)}`;
  return `$${value.toFixed(2)}`;
}
