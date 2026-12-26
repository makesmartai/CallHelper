export type AiErrorCode =
  | 'auth'
  | 'rate_limit'
  | 'model'
  | 'timeout'
  | 'network'
  | 'empty_response'
  | 'no_key'
  | 'unknown';

export class AnalysisError extends Error {
  code: AiErrorCode;

  constructor(code: AiErrorCode, message: string) {
    super(message);
    this.name = 'AnalysisError';
    this.code = code;
  }
}

export function sanitizeMessage(input: string, maxLength = 200): string {
  const cleaned = input
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\b(sk|hf|xai|key)[-_][A-Za-z0-9_-]{8,}/gi, '[redacted]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 1)}…` : cleaned;
}

export function classifyLlmError(err: unknown): { code: AiErrorCode; message: string } {
  if (err instanceof AnalysisError) {
    return { code: err.code, message: sanitizeMessage(err.message) };
  }
  const e = err as { status?: number; name?: string; message?: string; code?: string } | null;
  const status = typeof e?.status === 'number' ? e.status : undefined;
  const name = String(e?.name ?? '');
  const raw = String(e?.message ?? err ?? '');
  const lower = raw.toLowerCase();

  if (status === 401 || status === 403 || lower.includes('incorrect api key')) {
    return {
      code: 'auth',
      message: 'The provider rejected the API key. Check it in Keys.',
    };
  }
  if (status === 429 || e?.code === 'insufficient_quota') {
    return {
      code: 'rate_limit',
      message: 'Rate limit or quota reached. Check provider billing, wait, or pick another model.',
    };
  }
  if (
    status === 404 ||
    e?.code === 'model_not_found' ||
    (lower.includes('model') && lower.includes('not') && (lower.includes('exist') || lower.includes('found')))
  ) {
    return {
      code: 'model',
      message: 'This model is not available for the current key. Pick another model.',
    };
  }
  if (name.includes('Timeout') || lower.includes('timed out') || lower.includes('timeout')) {
    return {
      code: 'timeout',
      message: 'The provider took too long to respond. It will try again on a later pass.',
    };
  }
  if (name.includes('Connection') || lower.includes('connection error') || lower.includes('fetch failed')) {
    return {
      code: 'network',
      message: 'Could not reach the provider. Check your internet connection.',
    };
  }
  return { code: 'unknown', message: sanitizeMessage(raw) || 'Analysis failed.' };
}
