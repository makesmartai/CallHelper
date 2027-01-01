import { createHash } from 'crypto';
import { sanitizeMessage } from './llmErrors';

export type Provider = 'openai' | 'anthropic' | 'xai';
export const PROVIDERS: Provider[] = ['openai', 'anthropic', 'xai'];

export interface FallbackModel {
  id: string;
  label: string;
  provider: Provider;
}

export const FALLBACK_MODELS: FallbackModel[] = [
  { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra — flagship', provider: 'openai' },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol — balanced', provider: 'openai' },
  { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra — fast', provider: 'openai' },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna — fastest / lowest cost', provider: 'openai' },
  { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra — balanced', provider: 'openai' },
  { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol — highest quality', provider: 'openai' },
  { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna — fastest / lowest cost', provider: 'openai' },
  { id: 'gpt-4o-mini', label: 'GPT-4o mini — legacy economical', provider: 'openai' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 — fastest', provider: 'anthropic' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', provider: 'anthropic' },
  { id: 'grok-4.7', label: 'Grok 4.7', provider: 'xai' },
];

export interface CatalogModel {
  id: string;
  label: string;
  provider: Provider;
  source: 'fallback' | 'live';
  unlisted?: boolean;
  deprecated?: boolean;
  createdAt?: number;
}

export type ProviderState =
  | 'ok'
  | 'not_configured'
  | 'error'
  | 'stale';

export interface ProviderInfo {
  state: ProviderState;
  fetchedAt?: number;
  error?: { code: string; message: string };
  count?: number;
  partial?: boolean;
}

export interface CatalogResult {
  models: CatalogModel[];
  providers: Record<Provider, ProviderInfo>;
  generatedAt: number;
}

export function providerForModel(model: string): Provider {
  if (model.startsWith('claude-')) return 'anthropic';
  if (model.startsWith('grok-')) return 'xai';
  return 'openai';
}

const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;

export function isValidModelId(value: unknown): value is string {
  return typeof value === 'string' && MODEL_ID_PATTERN.test(value);
}

const OPENAI_EXCLUDE =
  /embed|whisper|tts|image|dall-e|moderation|realtime|transcribe|audio|live|translate|search|instruct|davinci|babbage|codex|computer-use|sora|rosalind|cyber|speech|omni-mod/i;

export function isLikelyChatModel(provider: Provider, id: string): boolean {
  if (!isValidModelId(id)) return false;
  switch (provider) {
    case 'openai':
      return /^(gpt-|chatgpt-|o\d)/i.test(id) && !OPENAI_EXCLUDE.test(id);
    case 'anthropic':
      return id.startsWith('claude-');
    case 'xai':
      return id.startsWith('grok-') && !/image|video|imagine|voice|tts|stt|embed/i.test(id);
  }
}

export type FetchLike = (
  url: string,
  init: { method: 'GET'; headers: Record<string, string>; signal: AbortSignal }
) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

export interface ListOptions {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  maxPages?: number;
  baseUrls?: Partial<Record<Provider, string>>;
  anthropicVersion?: string;
}

export const DEFAULT_BASE_URLS: Record<Provider, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  xai: 'https://api.x.ai/v1',
};

export class ModelListError extends Error {
  constructor(
    public code: 'auth' | 'rate_limit' | 'timeout' | 'network' | 'http' | 'bad_response',
    message: string
  ) {
    super(message);
  }
}

export interface ListedModel {
  id: string;
  label: string;
  createdAt?: number;
  deprecated?: boolean;
}

export interface ListOutcome {
  models: ListedModel[];
  partial: boolean;
}

function defaultFetch(): FetchLike {
  return (url, init) => fetch(url, init) as ReturnType<FetchLike>;
}

async function getJson(
  provider: Provider,
  url: string,
  headers: Record<string, string>,
  opts: ListOptions
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8000);
  try {
    const res = await (opts.fetchImpl ?? defaultFetch())(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new ModelListError('auth', 'The provider rejected the API key.');
      }
      if (res.status === 429) {
        throw new ModelListError('rate_limit', 'Rate limited while listing models.');
      }
      throw new ModelListError('http', `The ${provider} model list returned HTTP ${res.status}.`);
    }
    const body = await res.json();
    if (!body || typeof body !== 'object' || !Array.isArray((body as { data?: unknown }).data)) {
      throw new ModelListError('bad_response', 'Unexpected response shape from the model list.');
    }
    return body as Record<string, unknown>;
  } catch (err) {
    if (err instanceof ModelListError) throw err;
    if (controller.signal.aborted) {
      throw new ModelListError('timeout', 'The model list request timed out.');
    }
    if (err instanceof SyntaxError) {
      throw new ModelListError('bad_response', 'The model list was not valid JSON.');
    }
    throw new ModelListError('network', 'Could not reach the provider to list models.');
  } finally {
    clearTimeout(timer);
  }
}

export async function listProviderModels(
  provider: Provider,
  apiKey: string,
  opts: ListOptions = {}
): Promise<ListOutcome> {
  const base = (opts.baseUrls?.[provider] ?? DEFAULT_BASE_URLS[provider]).replace(/\/+$/, '');
  const maxPages = opts.maxPages ?? 10;
  const headers: Record<string, string> =
    provider === 'anthropic'
      ? {
          'x-api-key': apiKey,
          'anthropic-version': opts.anthropicVersion ?? process.env.ANTHROPIC_VERSION ?? '2023-06-01',
        }
      : { Authorization: `Bearer ${apiKey}` };

  const seen = new Map<string, ListedModel>();
  let cursor: string | null = null;
  let partial = false;

  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams();
    if (provider === 'anthropic') {
      params.set('limit', '1000');
      if (cursor) params.set('after_id', cursor);
    } else if (provider === 'openai') {
      params.set('limit', '1000');
      if (cursor) params.set('after', cursor);
    } else if (cursor) {
      params.set('after', cursor);
    }
    const query = params.toString();
    let body: Record<string, unknown>;
    try {
      body = await getJson(provider, `${base}/models${query ? `?${query}` : ''}`, headers, opts);
    } catch (err) {
      if (page > 0 && seen.size > 0) {
        partial = true;
        break;
      }
      throw err;
    }

    for (const raw of body.data as unknown[]) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const id = item.id;
      if (typeof id !== 'string' || !isLikelyChatModel(provider, id) || seen.has(id)) continue;
      let createdAt: number | undefined;
      if (typeof item.created === 'number') createdAt = item.created;
      else if (typeof item.created_at === 'string') {
        const t = Date.parse(item.created_at);
        if (!Number.isNaN(t)) createdAt = Math.floor(t / 1000);
      }
      const lifecycle = item.lifecycle;
      if (lifecycle === 'retired') continue;
      const shutdown = item.shutdown_date;
      const deprecated =
        lifecycle === 'deprecated' || (typeof shutdown === 'string' && shutdown.length > 0);
      seen.set(id, {
        id,
        label:
          typeof item.display_name === 'string' && item.display_name.trim()
            ? item.display_name.trim().slice(0, 80)
            : id,
        createdAt,
        deprecated: deprecated || undefined,
      });
    }

    const hasMore = body.has_more === true;
    const lastId = typeof body.last_id === 'string' && body.last_id ? body.last_id : null;
    if (!hasMore) return { models: [...seen.values()], partial };
    if (!lastId || lastId === cursor) {
      partial = true;
      break;
    }
    cursor = lastId;
    if (page === maxPages - 1) partial = true;
  }
  return { models: [...seen.values()], partial };
}

export function mergeModels(
  live: Partial<Record<Provider, ListedModel[]>>
): CatalogModel[] {
  const out: CatalogModel[] = [];
  for (const provider of PROVIDERS) {
    const fallback = FALLBACK_MODELS.filter((m) => m.provider === provider);
    const listed = live[provider];
    if (!listed) {
      for (const m of fallback) out.push({ ...m, source: 'fallback' });
      continue;
    }
    const sorted = [...listed].sort(
      (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || a.id.localeCompare(b.id)
    );
    const liveIds = new Set(sorted.map((m) => m.id));
    const known = new Map(fallback.map((m) => [m.id, m.label]));
    for (const m of sorted.slice(0, 60)) {
      out.push({
        id: m.id,
        label: known.get(m.id) ?? m.label,
        provider,
        source: 'live',
        deprecated: m.deprecated,
        createdAt: m.createdAt,
      });
    }
    for (const m of fallback) {
      if (!liveIds.has(m.id)) out.push({ ...m, source: 'fallback', unlisted: true });
    }
  }
  return out;
}

interface CacheEntry {
  keyHash: string;
  models: ListedModel[];
  fetchedAt: number;
  partial: boolean;
  error?: { code: string; message: string };
}

export const FRESH_MS = 10 * 60 * 1000;
export const MAX_STALE_MS = 24 * 60 * 60 * 1000;

function hashKey(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 16);
}

export class ModelCatalog {
  private cache = new Map<Provider, CacheEntry>();
  private inflight: Promise<CatalogResult> | null = null;

  constructor(
    private getKeys: () => Record<Provider, string>,
    private opts: ListOptions = {},
    private now: () => number = Date.now
  ) {}

  async get(force = false): Promise<CatalogResult> {
    if (this.inflight) return this.inflight;
    this.inflight = this.refresh(force).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  knownIds(): Set<string> {
    const ids = new Set(FALLBACK_MODELS.map((m) => m.id));
    for (const entry of this.cache.values()) for (const m of entry.models) ids.add(m.id);
    return ids;
  }

  private async refresh(force: boolean): Promise<CatalogResult> {
    const keys = this.getKeys();
    const now = this.now();
    const live: Partial<Record<Provider, ListedModel[]>> = {};
    const info = {} as Record<Provider, ProviderInfo>;

    await Promise.all(
      PROVIDERS.map(async (provider) => {
        const key = keys[provider];
        if (!key) {
          this.cache.delete(provider);
          info[provider] = { state: 'not_configured' };
          return;
        }
        const hash = hashKey(key);
        let entry = this.cache.get(provider);
        if (entry && entry.keyHash !== hash) {
          this.cache.delete(provider);
          entry = undefined;
        }
        const fresh = entry && !entry.error && now - entry.fetchedAt < FRESH_MS;
        if (!fresh || force) {
          try {
            const outcome = await listProviderModels(provider, key, this.opts);
            entry = {
              keyHash: hash,
              models: outcome.models,
              fetchedAt: now,
              partial: outcome.partial,
            };
            this.cache.set(provider, entry);
          } catch (err) {
            const error =
              err instanceof ModelListError
                ? { code: err.code, message: sanitizeMessage(err.message) }
                : { code: 'network', message: 'Could not list models.' };
            if (entry && now - entry.fetchedAt < MAX_STALE_MS) {
              entry = { ...entry, error };
              this.cache.set(provider, entry);
            } else {
              this.cache.delete(provider);
              info[provider] = { state: 'error', error };
              return;
            }
          }
        }
        if (!entry) return;
        live[provider] = entry.models;
        info[provider] = {
          state: entry.error ? 'stale' : 'ok',
          fetchedAt: entry.fetchedAt,
          count: entry.models.length,
          partial: entry.partial || undefined,
          error: entry.error,
        };
      })
    );

    return { models: mergeModels(live), providers: info, generatedAt: now };
  }
}
