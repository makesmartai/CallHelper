const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  listProviderModels,
  ModelCatalog,
  mergeModels,
  isValidModelId,
  isLikelyChatModel,
  providerForModel,
  FALLBACK_MODELS,
} = require('../dist/lib/modelCatalog');

const KEY = 'sk-test-SECRET-1234567890abcdef';

function mockFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, headers: init.headers });
    const r = await handler(url, init, calls.length);
    return {
      ok: r.status === undefined || (r.status >= 200 && r.status < 300),
      status: r.status ?? 200,
      json: async () => {
        if (r.badJson) throw new SyntaxError('bad');
        return r.body;
      },
    };
  };
  fn.calls = calls;
  return fn;
}

test('fallback list includes current OpenAI models and keeps existing ones', () => {
  const ids = FALLBACK_MODELS.map((m) => m.id);
  for (const id of ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-5.6-terra', 'claude-sonnet-5-5', 'grok-4.7']) {
    assert.ok(ids.includes(id), id);
  }
});

test('id validation and provider routing', () => {
  assert.ok(isValidModelId('gpt-6.3-astra'));
  assert.ok(!isValidModelId('bad model'));
  assert.ok(!isValidModelId('../etc'));
  assert.ok(!isValidModelId(''));
  assert.ok(!isValidModelId(42));
  assert.equal(providerForModel('claude-opus-5-5'), 'anthropic');
  assert.equal(providerForModel('grok-4.7'), 'xai');
  assert.equal(providerForModel('gpt-6-luna'), 'openai');
  assert.ok(isLikelyChatModel('openai', 'gpt-6.2-sol'));
  assert.ok(!isLikelyChatModel('openai', 'text-embedding-3-large'));
  assert.ok(!isLikelyChatModel('openai', 'gpt-image-2.5-flare'));
  assert.ok(!isLikelyChatModel('openai', 'gpt-realtime-2.1'));
});

test('openai listing filters non-chat models and follows pagination', async () => {
  const f = mockFetch((url) => {
    if (!url.includes('after=')) {
      return {
        body: {
          has_more: true,
          last_id: 'gpt-6.2-sol',
          data: [
            { id: 'gpt-6.3-astra', created: 30 },
            { id: 'text-embedding-3-small', created: 29 },
            { id: 'gpt-6.2-sol', created: 20, shutdown_date: '2027-01-01' },
          ],
        },
      };
    }
    assert.ok(url.includes('after=gpt-6.2-sol'));
    return { body: { has_more: false, data: [{ id: 'gpt-6-luna', created: 10 }, { id: 'gpt-6.3-astra', created: 30 }] } };
  });
  const out = await listProviderModels('openai', KEY, { fetchImpl: f });
  assert.deepEqual(out.models.map((m) => m.id), ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna']);
  assert.equal(out.models[1].deprecated, true);
  assert.equal(out.partial, false);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].headers.Authorization, `Bearer ${KEY}`);
});

test('anthropic listing uses x-api-key, cursors and skips retired', async () => {
  const f = mockFetch((url) =>
    !url.includes('after_id')
      ? { body: { has_more: true, last_id: 'a', data: [{ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', created_at: '2026-09-21T00:00:00Z', lifecycle: 'active' }, { id: 'claude-old', lifecycle: 'retired' }] } }
      : { body: { has_more: false, data: [{ id: 'claude-sonnet-5-5', lifecycle: 'deprecated' }] } }
  );
  const out = await listProviderModels('anthropic', KEY, { fetchImpl: f });
  assert.deepEqual(out.models.map((m) => m.id), ['claude-opus-5-5', 'claude-sonnet-5-5']);
  assert.equal(out.models[0].label, 'Claude Opus 5.5');
  assert.equal(out.models[1].deprecated, true);
  assert.equal(f.calls[0].headers['x-api-key'], KEY);
  assert.ok(f.calls[0].headers['anthropic-version']);
});

test('pagination stops on stuck cursor, keeps partial results on later failure', async () => {
  const stuck = mockFetch(() => ({ body: { has_more: true, last_id: 'x', data: [{ id: 'gpt-6-luna' }] } }));
  const a = await listProviderModels('openai', KEY, { fetchImpl: stuck });
  assert.equal(a.partial, true);
  assert.equal(stuck.calls.length, 2);

  const flaky = mockFetch((_u, _i, n) =>
    n === 1 ? { body: { has_more: true, last_id: 'p', data: [{ id: 'gpt-6-luna' }] } } : { status: 400, body: {} }
  );
  const b = await listProviderModels('openai', KEY, { fetchImpl: flaky });
  assert.equal(b.partial, true);
  assert.equal(b.models.length, 1);
});

test('errors are classified and never contain the key', async () => {
  for (const [status, code] of [[401, 'auth'], [429, 'rate_limit'], [500, 'http']]) {
    await assert.rejects(
      listProviderModels('openai', KEY, { fetchImpl: mockFetch(() => ({ status, body: {} })) }),
      (e) => e.code === code && !String(e.message).includes('SECRET')
    );
  }
  await assert.rejects(
    listProviderModels('openai', KEY, { fetchImpl: mockFetch(() => ({ body: { nope: 1 } })) }),
    (e) => e.code === 'bad_response'
  );
  await assert.rejects(
    listProviderModels('openai', KEY, { fetchImpl: mockFetch(() => ({ badJson: true })) }),
    (e) => e.code === 'bad_response'
  );
  await assert.rejects(
    listProviderModels('openai', KEY, { fetchImpl: async () => { throw new Error(`boom ${KEY}`); } }),
    (e) => e.code === 'network' && !String(e.message).includes('SECRET')
  );
  await assert.rejects(
    listProviderModels('openai', KEY, {
      timeoutMs: 20,
      fetchImpl: (_u, init) => new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))),
    }),
    (e) => e.code === 'timeout'
  );
});

test('merge keeps fallback entries and flags unlisted ones', () => {
  const merged = mergeModels({ openai: [{ id: 'gpt-6.3-astra', label: 'x', createdAt: 5 }] });
  const astra = merged.find((m) => m.id === 'gpt-6.3-astra');
  assert.equal(astra.source, 'live');
  assert.equal(astra.label, 'GPT-6.3 Astra — flagship');
  assert.equal(merged.find((m) => m.id === 'gpt-5.6-terra').unlisted, true);
  assert.equal(merged.find((m) => m.id === 'grok-4.7').source, 'fallback');
});

test('catalog: not configured, caching, stale fallback, key change', async () => {
  let keys = { openai: KEY, anthropic: '', xai: '' };
  let mode = 'ok';
  const f = mockFetch(() =>
    mode === 'ok'
      ? { body: { has_more: false, data: [{ id: 'gpt-6.3-astra', created: 1 }] } }
      : { status: 500, body: {} }
  );
  let t = 1_000_000;
  const cat = new ModelCatalog(() => keys, { fetchImpl: f }, () => t);

  let r = await cat.get();
  assert.equal(r.providers.openai.state, 'ok');
  assert.equal(r.providers.anthropic.state, 'not_configured');
  assert.ok(r.models.some((m) => m.id === 'claude-sonnet-5-5'));
  assert.equal(JSON.stringify(r).includes('SECRET'), false);

  await cat.get();
  assert.equal(f.calls.length, 1);

  mode = 'fail';
  t += 11 * 60 * 1000;
  r = await cat.get();
  assert.equal(r.providers.openai.state, 'stale');
  assert.equal(r.providers.openai.error.code, 'http');
  assert.ok(r.models.some((m) => m.id === 'gpt-6.3-astra' && m.source === 'live'));
  assert.ok(cat.knownIds().has('gpt-6.3-astra'));

  t += 25 * 60 * 60 * 1000;
  r = await cat.get();
  assert.equal(r.providers.openai.state, 'error');
  assert.ok(r.models.every((m) => m.source === 'fallback'));

  mode = 'ok';
  keys = { ...keys, openai: 'sk-other-key-aaaaaaaaaaaa' };
  r = await cat.get(true);
  assert.equal(r.providers.openai.state, 'ok');
});
