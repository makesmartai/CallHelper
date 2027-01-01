import { describe, expect, it } from 'vitest';
import { summarizeMicTest } from './micLevel';
import { applyChunkCorrection, liveChunks, nextChunkId } from './corrections';
import { callCost, formatUsd, projectHourly, sessionCost } from './analysisCost';
import { aiView, diarView } from './serviceStatus';
import { normalizeChunks } from './sessionAutosave';

const chunk = { id: 1, text: 'hello', isFinal: true, timestamp: 1, speaker: 'Speaker 1' };

describe('mic test', () => {
  it('detects silence and good input', () => {
    expect(summarizeMicTest([]).verdict).toBe('no_signal');
    expect(summarizeMicTest(Array(10).fill({ rms: 0.1, peak: 0.4 })).verdict).toBe('good');
    expect(summarizeMicTest(Array(10).fill({ rms: 0.002, peak: 0.01 })).verdict).toBe('too_quiet');
  });
});

describe('corrections', () => {
  it('edits, locks and restores', () => {
    const edited = applyChunkCorrection(chunk, { text: 'hello world' })!;
    expect(edited.edited).toBe(true);
    expect(edited.originalText).toBe('hello');
    expect(applyChunkCorrection(edited, { text: '  ' })).toBeNull();
    const locked = applyChunkCorrection(edited, { speaker: 'Speaker 2' })!;
    expect(locked.speakerLocked).toBe(true);
    expect(applyChunkCorrection(locked, { autoSpeaker: true })!.speakerLocked).toBeUndefined();
    expect(applyChunkCorrection(edited, { restore: true })!.text).toBe('hello');
  });
  it('ids and live filtering', () => {
    expect(nextChunkId([chunk, { ...chunk, id: 5 }])).toBe(6);
    expect(liveChunks([chunk, { ...chunk, id: -3 }])).toHaveLength(1);
  });
  it('keeps new fields on import', () => {
    const [c] = normalizeChunks([{ ...chunk, speakerLocked: true, edited: true, originalText: 'hi' }]);
    expect(c.speakerLocked).toBe(true);
    expect(c.originalText).toBe('hi');
    expect(normalizeChunks([{ text: 'old', timestamp: 1 }])[0].id).toBe(1);
  });
});

describe('cost', () => {
  it('prices calls and handles unknown models', () => {
    expect(callCost('gpt-5.6-terra', 1_000_000, 1_000_000)).toBeCloseTo(14);
    expect(callCost('mystery', 1, 1)).toBeNull();
    expect(formatUsd(0.00123)).toBe('$0.0012');
    expect(sessionCost([], 's').calls).toBe(0);
  });
  it('projects zero while paused and unavailable for unknown models', () => {
    const base = { entries: [], sessionId: 's', model: 'gpt-5.6-terra', intervalMs: 10000, paused: false, estimatedInputChars: 4000 };
    expect(projectHourly({ ...base, paused: true }).kind).toBe('paused');
    expect(projectHourly({ ...base, model: 'mystery' }).kind).toBe('unavailable');
    const slow = projectHourly(base);
    const fast = projectHourly({ ...base, intervalMs: 60000 });
    if (slow.kind === 'estimate' && fast.kind === 'estimate') expect(slow.usd).toBeGreaterThan(fast.usd);
    else throw new Error('expected estimates');
  });
});

describe('status views', () => {
  const diar = {
    enabled: true, sessionActive: true, notConfiguredInSession: false, status: 'retrying',
    detail: 'timeout', code: 'timeout', nextAttemptAt: 10_000, failures: 1, lastSuccessAt: null,
    lastError: null, health: 'ready' as const,
  };
  it('distinguishes diarization states', () => {
    expect(diarView(diar, 0).badge).toBe('retrying');
    expect(diarView({ ...diar, status: 'running' }, 0).badge).toBe('active');
    expect(diarView({ ...diar, enabled: false }, 0).badge).toBe('off');
    expect(diarView({ ...diar, status: 'error', failures: 3 }, 0).badge).toBe('error');
  });
  const ai = { sessionActive: true, mock: false, paused: false, status: 'waiting', waitingFor: 'no_speech', health: 'ready' as const };
  it('distinguishes paused, waiting and error', () => {
    expect(aiView({ ...ai, paused: true }, 0).badge).toBe('paused');
    expect(aiView(ai, 0).badge).toBe('waiting');
    expect(aiView({ ...ai, status: 'error', code: 'auth', detail: 'bad key' }, 0).badge).toBe('error');
  });
});
