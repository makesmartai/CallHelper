const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Duplex } = require('node:stream');
const WebSocket = require('ws');
process.env.TRANSCRIPTION_SERVICE = 'deepgram';
const { DeepgramService } = require('../dist/services/deepgram');

function fakeSocket() {
  return Object.assign(new EventEmitter(), {
    readyState: WebSocket.CONNECTING,
    sent: [],
    send(data) { this.sent.push(data); },
    open() { this.readyState = WebSocket.OPEN; this.emit('open'); },
    close() { this.readyState = WebSocket.CLOSED; this.emit('close', 1000, ''); },
  });
}

test('a real ws handshake timeout emits a handled error and retries', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  // Accept the HTTP request without ever returning an upgrade response.
  const stalled = new WebSocket('ws://localhost', {
    createConnection: () => new Duplex({ read() {}, write(data, enc, cb) { cb(); } }),
  });
  const next = fakeSocket();
  const sockets = [stalled, next];
  const service = new DeepgramService(() => sockets.shift());
  const statuses = [];
  const started = service.start(() => {}, status => statuses.push(status));
  const closed = new Promise(resolve => stalled.once('close', resolve));
  t.mock.timers.tick(8000);
  await closed;
  t.mock.timers.tick(1000);
  next.open();
  await started;
  assert.deepEqual(statuses, ['connecting', 'disconnected', 'connecting', 'connected']);
  t.mock.timers.tick(4000);
  assert.deepEqual(JSON.parse(next.sent[0]), { type: 'KeepAlive' });
  await service.stop();
});

test('reconnect replays bounded PCM and keeps timestamps on the session timeline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const first = fakeSocket();
  const second = fakeSocket();
  const sockets = [first, second];
  const results = [];
  const service = new DeepgramService(() => sockets.shift());
  const started = service.start(chunk => results.push(chunk), () => {});
  first.open();
  await started;
  service.sendAudio(Buffer.alloc(32000));
  first.close();
  for (let i = 0; i < 11; i++) service.sendAudio(Buffer.alloc(32000, i));
  t.mock.timers.tick(1000);
  second.open();
  assert.deepEqual(second.sent.map(chunk => chunk[0]), [1,2,3,4,5,6,7,8,9,10]);
  second.emit('message', JSON.stringify({
    type: 'Results', is_final: true, start: 0.5, duration: 1,
    channel: { alternatives: [{ transcript: 'hello' }] },
  }));
  assert.equal(results[0].audioStart, 2.5);
  assert.equal(results[0].audioEnd, 3.5);
  second.close();
  await service.stop();
  t.mock.timers.tick(30000);
  assert.equal(sockets.length, 0);
});

test('stop during startup backoff cancels both start and retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = fakeSocket();
  let attempts = 0;
  const service = new DeepgramService(() => { attempts++; return first; });
  const started = service.start(() => {}, () => {});
  first.close();
  await service.stop();
  await assert.rejects(started, /cancelled/);
  t.mock.timers.tick(30000);
  assert.equal(attempts, 1);
});

test('persistent startup failure reports an error and stops retrying', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let socket;
  let attempts = 0;
  const statuses = [];
  const service = new DeepgramService(() => {
    attempts++;
    socket = fakeSocket();
    return socket;
  });
  const started = service.start(() => {}, status => statuses.push(status));
  socket.close();
  t.mock.timers.tick(1000);
  socket.emit('error', new Error('offline'));
  socket.close();
  await assert.rejects(started, /offline/);
  t.mock.timers.tick(30000);
  assert.equal(attempts, 2);
  assert.equal(statuses.at(-1), 'error');
});
