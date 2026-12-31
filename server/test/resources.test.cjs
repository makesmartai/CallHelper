const { test } = require('node:test');
const assert = require('node:assert/strict');
const { processTree, recordAutosave, resources } = require('../dist/lib/resources');

test('only the launcher and its descendants contribute to app usage', () => {
  const tree = processTree(`
    10 1 0:00.01 10
    20 10 122:05.25 20
    30 20 1-01:02:03 30
    40 10 00:01:30 40
    50 1 00:02:03 50
  `, 10);
  assert.deepEqual([...tree.keys()], [10, 20, 30, 40]);
  assert.equal(tree.get(20).seconds, 7325.25);
  assert.equal(tree.get(30).seconds, 90123);
  assert.equal(tree.get(40).rss, 40960);
});

test('standalone samples share one read and report backend and autosave counters', async () => {
  delete process.env.COPILOT_LAUNCHER_PID;
  recordAutosave(42.6, 32000);
  const pending = resources();
  assert.equal(resources(), pending);
  const data = await pending;
  assert.equal(data.stack, false);
  assert.equal(data.sidecar, null);
  assert.ok(data.app.rss > 0);
  assert.equal(data.app.cpu, null);
  assert.equal(data.hostCpu, null);
  assert.equal(data.autosave.ms, 43);
  assert.equal(data.autosave.bytes, 32000);
  assert.ok(data.total >= data.free);
});
