export type Provider = 'openai' | 'anthropic' | 'xai';

export interface ModelOption {
  id: string;
  label: string;
  provider: Provider;
  source: 'fallback' | 'live' | 'custom';
  unlisted?: boolean;
  deprecated?: boolean;
}

export interface ProviderInfo {
  state: 'ok' | 'not_configured' | 'error' | 'stale';
  fetchedAt?: number;
  error?: { code: string; message: string };
  count?: number;
  partial?: boolean;
}

export interface ModelCatalogResponse {
  models: ModelOption[];
  providers: Record<Provider, ProviderInfo>;
  generatedAt: number;
}

export const FALLBACK_OPTIONS: ModelOption[] = [
  { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra — flagship', provider: 'openai', source: 'fallback' },
  { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol — balanced', provider: 'openai', source: 'fallback' },
  { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra — fast', provider: 'openai', source: 'fallback' },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna — fastest / lowest cost', provider: 'openai', source: 'fallback' },
  { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra — balanced', provider: 'openai', source: 'fallback' },
  { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol — highest quality', provider: 'openai', source: 'fallback' },
  { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna — fastest / lowest cost', provider: 'openai', source: 'fallback' },
  { id: 'gpt-4o-mini', label: 'GPT-4o mini — legacy economical', provider: 'openai', source: 'fallback' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 — fastest', provider: 'anthropic', source: 'fallback' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', provider: 'anthropic', source: 'fallback' },
  { id: 'grok-4.7', label: 'Grok 4.7', provider: 'xai', source: 'fallback' },
];

export const PROVIDER_LABELS: Record<Provider, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  xai: 'xAI',
};

const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;

export function isValidModelId(value: string): boolean {
  return MODEL_ID_PATTERN.test(value);
}

export function providerOf(id: string): Provider {
  if (id.startsWith('claude-')) return 'anthropic';
  if (id.startsWith('grok-')) return 'xai';
  return 'openai';
}

export function buildOptions(
  catalog: ModelCatalogResponse | null,
  selected: string
): ModelOption[] {
  const base = catalog && catalog.models.length > 0 ? catalog.models : FALLBACK_OPTIONS;
  if (selected && !base.some((m) => m.id === selected)) {
    return [
      ...base,
      { id: selected, label: `${selected} — custom`, provider: providerOf(selected), source: 'custom' },
    ];
  }
  return base;
}

export function optionLabel(option: ModelOption): string {
  let label = option.label;
  if (option.deprecated) label += ' (deprecated)';
  if (option.unlisted) label += ' (not in provider list)';
  return label;
}

export function catalogSummary(catalog: ModelCatalogResponse | null, loading: boolean): string {
  if (loading) return 'Checking provider model lists…';
  if (!catalog) return 'Using the built-in model list. The server could not be reached.';
  const parts: string[] = [];
  for (const provider of ['openai', 'anthropic', 'xai'] as Provider[]) {
    const info = catalog.providers[provider];
    if (!info) continue;
    const name = PROVIDER_LABELS[provider];
    if (info.state === 'ok') {
      parts.push(`${name}: ${info.count ?? 0} live${info.partial ? ' (partial list)' : ''}`);
    } else if (info.state === 'stale') {
      parts.push(`${name}: showing an older list (${info.error?.message ?? 'refresh failed'})`);
    } else if (info.state === 'error') {
      parts.push(`${name}: built-in list (${info.error?.message ?? 'listing failed'})`);
    } else {
      parts.push(`${name}: no key, built-in list`);
    }
  }
  return parts.join(' · ');
}

export async function fetchModelCatalog(
  apiBase: string,
  refresh: boolean,
  fetchImpl: typeof fetch = fetch
): Promise<ModelCatalogResponse | null> {
  try {
    const res = await fetchImpl(`${apiBase}/models${refresh ? '?refresh=1' : ''}`);
    if (!res.ok) return null;
    const body = (await res.json()) as Partial<ModelCatalogResponse>;
    if (!body || !Array.isArray(body.models) || !body.providers) return null;
    const models = body.models.filter(
      (m): m is ModelOption =>
        !!m && typeof m.id === 'string' && isValidModelId(m.id) && typeof m.label === 'string'
    );
    return { models, providers: body.providers, generatedAt: body.generatedAt ?? Date.now() };
  } catch {
    return null;
  }
}
