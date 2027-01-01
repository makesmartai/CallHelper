import { describe, expect, it } from 'vitest';
import {
  FALLBACK_OPTIONS,
  buildOptions,
  catalogSummary,
  fetchModelCatalog,
  isValidModelId,
  providerOf,
} from './modelOptions';
import { callCost } from './analysisCost';

const catalog = {
  models: [{ id: 'gpt-6.3-astra', label: 'Astra', provider: 'openai' as const, source: 'live' as const }],
  providers: {
    openai: { state: 'ok' as const, count: 1 },
    anthropic: { state: 'not_configured' as const },
    xai: { state: 'error' as const, error: { code: 'auth', message: 'The provider rejected the API key.' } },
  },
  generatedAt: 1,
};

describe('model options', () => {
  it('falls back when no catalog and includes current models', () => {
    const ids = buildOptions(null, 'gpt-6.2-sol').map((m) => m.id);
    expect(ids).toEqual(FALLBACK_OPTIONS.map((m) => m.id));
    expect(ids).toContain('gpt-6.3-astra');
  });
  it('keeps a saved or custom selection that is not listed', () => {
    const opts = buildOptions(catalog, 'my-ft-model');
    expect(opts[opts.length - 1]).toMatchObject({ id: 'my-ft-model', source: 'custom' });
  });
  it('validates manual IDs and infers providers', () => {
    expect(isValidModelId('gpt-6-luna')).toBe(true);
    expect(isValidModelId('not an id')).toBe(false);
    expect(providerOf('claude-opus-5-5')).toBe('anthropic');
    expect(providerOf('grok-4.7')).toBe('xai');
  });
  it('summarizes provider states without secrets', () => {
    const text = catalogSummary(catalog, false);
    expect(text).toContain('OpenAI: 1 live');
    expect(text).toContain('no key');
    expect(text).toContain('rejected');
  });
  it('handles failed and malformed catalog fetches', async () => {
    expect(await fetchModelCatalog('x', false, (async () => { throw new Error('down'); }) as unknown as typeof fetch)).toBeNull();
    expect(await fetchModelCatalog('x', false, (async () => ({ ok: true, json: async () => ({}) })) as unknown as typeof fetch)).toBeNull();
    const ok = await fetchModelCatalog('x', true, (async (url: string) => {
      expect(url).toBe('x/models?refresh=1');
      return { ok: true, json: async () => ({ ...catalog, models: [...catalog.models, { id: 'bad id', label: 'x' }] }) };
    }) as unknown as typeof fetch);
    expect(ok?.models).toHaveLength(1);
  });
  it('prices the new OpenAI models', () => {
    expect(callCost('gpt-6.3-astra', 1_000_000, 1_000_000)).toBeCloseTo(48);
    expect(callCost('gpt-6-luna', 1_000_000, 0)).toBeCloseTo(0.1);
  });
});
