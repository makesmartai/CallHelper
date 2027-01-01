const { test } = require('node:test');
const assert = require('node:assert/strict');
const { snapshot, context, localCue } = require('../dist/lib/coach');
function tone(seconds) {
  const pcm = Buffer.alloc(seconds * 32000);
  for (let i = 0; i < seconds * 16000; i++)
    pcm.writeInt16LE(
      Math.round((i < 160000 ? 3000 : 9000) * Math.sin((2 * Math.PI * 160 * i) / 16000)),
      i * 2,
    );
  return pcm;
}
const seg = (start, end, speaker) => ({ start, end, speaker });
test('window offsets, level, pitch, reply gap and WPM', () => {
  const d = snapshot(
    tone(15),
    80,
    [seg(80, 84, 'A'), seg(85, 95, 'B')],
    [
      { start: 80, end: 83, text: 'You never listen' },
      {
        start: 85,
        end: 94,
        text: 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty',
      },
    ],
    'B',
  );
  assert.equal(d.metrics.pitch, 160);
  assert.equal(d.metrics.delay, 1);
  assert.equal(d.metrics.wpm, 120);
  assert.equal(d.metrics.share, 71);
  assert.ok(Math.abs(d.metrics.volume - 9.54) < 0.2);
  assert.equal(localCue(d, 'B')[0], 'Check your volume');
});
test('overlap does not contaminate acoustic metrics or enter the coaching prompt', () => {
  const d = snapshot(
    tone(4),
    0,
    [seg(0, 4, 'A'), seg(0, 4, 'B')],
    [{ start: 1, end: 3, text: 'unattributed' }],
    'A',
  );
  assert.equal(d.metrics.overlap, 4);
  assert.equal(d.metrics.pitch, null);
  assert.equal(d.metrics.volume, null);
  assert.equal(d.lines[0].speaker, null);
  assert.ok(!context(d, 'A').includes('unattributed'));
});
test('only coach the selected speaker, anonymous prompt labels', () => {
  const d = snapshot(
    tone(5),
    0,
    [seg(0, 2, 'Jay'), seg(2, 5, 'Friend')],
    [
      { start: 0, end: 1, text: 'You should' },
      { start: 1, end: 2, text: 'try this.' },
      { start: 2, end: 4, text: 'Okay.' },
    ],
    'Jay',
  );
  assert.match(localCue(d, 'Jay')[0], /advising/);
  assert.equal(localCue(d, 'Friend')[0], 'Keep listening');
  assert.deepEqual(JSON.parse(context(d, 'Jay')).conversation, [
    ['ME', 'You should'],
    ['ME', 'try this.'],
    ['OTHER', 'Okay.'],
  ]);
});
test('insufficient evidence stays blank', () => {
  const d = snapshot(tone(1), 0, [], [], '');
  for (const field of ['pitch', 'volume', 'delay', 'overlap', 'share', 'wpm'])
    assert.equal(d.metrics[field], null);
});
