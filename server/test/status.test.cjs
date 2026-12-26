const { test } = require('node:test');
const assert = require('node:assert/strict');
const { classifyLlmError, sanitizeMessage, AnalysisError } = require('../dist/lib/llmErrors');
const { decideAutoRun, normalizeInterval } = require('../dist/lib/cadence');
const { TranscriptBuffer } = require('../dist/lib/transcriptBuffer');
const { pickSpeakerWithConfidence } = require('../dist/services/diarization');

test('errors are classified and sanitized', () => {
  assert.equal(classifyLlmError({ status: 401, message: 'Incorrect API key sk-abcdefghijkl' }).code, 'auth');
  assert.equal(classifyLlmError({ status: 429 }).code, 'rate_limit');
  assert.equal(classifyLlmError({ status: 404 }).code, 'model');
  assert.equal(classifyLlmError(new Error('Request timed out')).code, 'timeout');
  assert.equal(classifyLlmError(new AnalysisError('no_key', 'No key')).code, 'no_key');
  assert.ok(!sanitizeMessage('Bearer abc.def.ghi and sk-1234567890abcdef').includes('1234567890'));
});

const base = {
  source: 'tick',
  now: 100_000,
  lastAutoRunAt: 0,
  intervalMs: 10_000,
  newChars: 100,
  minChars: 20,
  silenceQueued: false,
  paused: false,
  backoffUntil: 0,
  hasPrompt: true,
  inFlight: false,
  transcriptEmpty: false,
};

test('cadence gating', () => {
  assert.equal(normalizeInterval(10000, 3000), 10000);
  assert.equal(normalizeInterval(1234, 3000), 3000);
  assert.deepEqual(decideAutoRun(base), { action: 'run' });
  assert.equal(decideAutoRun({ ...base, paused: true }).reason, 'paused');
  assert.equal(decideAutoRun({ ...base, inFlight: true }).reason, 'in_flight');
  assert.equal(decideAutoRun({ ...base, backoffUntil: base.now + 1 }).reason, 'backoff');
  assert.equal(decideAutoRun({ ...base, lastAutoRunAt: base.now - 1000 }).reason, 'interval');
  assert.equal(decideAutoRun({ ...base, newChars: 5 }).reason, 'more_text');
  assert.equal(decideAutoRun({ ...base, transcriptEmpty: true }).reason, 'no_speech');
  assert.deepEqual(
    decideAutoRun({ ...base, source: 'silence', lastAutoRunAt: base.now - 1000 }),
    { action: 'queue' }
  );
  assert.deepEqual(decideAutoRun({ ...base, source: 'silence' }), { action: 'run' });
  assert.equal(decideAutoRun({ ...base, source: 'silence', newChars: 0 }).reason, 'no_new_text');
});

test('transcript buffer keeps locked speakers, ids and reasoning mark', () => {
  const b = new TranscriptBuffer();
  const a = b.addFinal({ text: 'hello there', timestamp: 1, audioStart: 0, audioEnd: 2 });
  assert.equal(a.id, 1);
  const edited = b.correctChunk(1, { text: 'hello you' });
  assert.equal(edited.edited, true);
  assert.equal(edited.originalText, 'hello there');
  assert.equal(b.correctChunk(1, { text: '   ' }), 'invalid');
  b.correctChunk(1, { speaker: 'Speaker 2' });
  b.applyDiarization(() => ({ speaker: 'Speaker 1', confidence: 'likely' }));
  assert.equal(b.getFinalChunks()[0].speaker, 'Speaker 2');
  assert.equal(b.getFinalChunks()[0].speakerLocked, true);
  b.correctChunk(1, { restore: true });
  assert.equal(b.getFinalChunks()[0].text, 'hello there');
  const mark = b.getReasoningMark();
  b.markReasoningCalled();
  assert.equal(b.newCharsSinceLastReasoning(), 0);
  b.restoreReasoningMark(mark);
  assert.ok(b.newCharsSinceLastReasoning() > 0);
  b.replaceFinalChunks([{ id: 7, text: 'x', timestamp: 2, speaker: 'Speaker 1', speakerLocked: true }]);
  assert.equal(b.getFinalChunks()[0].id, 7);
  assert.equal(b.addFinal({ text: 'y', timestamp: 3, audioStart: 0, audioEnd: 1 }).id, 8);
});

test('confidence tiers', () => {
  const clear = pickSpeakerWithConfidence([{ start: 0, end: 5, speaker: 'Speaker 1' }], 0, 5);
  assert.equal(clear.tier, 'likely');
  const none = pickSpeakerWithConfidence([], 0, 5);
  assert.equal(none.tier, 'unassigned');
  const split = pickSpeakerWithConfidence(
    [
      { start: 0, end: 3, speaker: 'Speaker 1' },
      { start: 3, end: 5, speaker: 'Speaker 2' },
    ],
    0,
    5
  );
  assert.equal(split.tier, 'uncertain');
});
