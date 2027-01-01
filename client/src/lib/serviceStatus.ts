export type ServiceReadiness = 'ready' | 'mock' | 'disabled' | 'error' | 'unknown';

export type BadgeStatus =
  | 'connected'
  | 'ready'
  | 'disconnected'
  | 'connecting'
  | 'error'
  | 'mock'
  | 'paused'
  | 'off'
  | 'active'
  | 'starting'
  | 'retrying'
  | 'waiting'
  | 'running'
  | 'notconfigured';

export interface StatusView {
  badge: BadgeStatus;
  headline: string;
  lines: string[];
  fix?: string;
  tone: 'ok' | 'neutral' | 'warn' | 'error';
}

export interface ErrorInfo {
  message: string;
  code: string;
  at: number;
}

export function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatAgo(ms: number, now: number): string {
  const secs = Math.max(0, Math.round((now - ms) / 1000));
  if (secs < 5) return 'just now';
  if (secs < 60) return `${secs} s ago`;
  const mins = Math.round(secs / 60);
  return `${mins} min ago`;
}

export function secondsUntil(target: number | undefined, now: number): number | null {
  if (target === undefined) return null;
  return Math.max(0, Math.ceil((target - now) / 1000));
}

export function diarFix(code: string | undefined): string | undefined {
  switch (code) {
    case 'auth':
      return 'Re-enter the Hugging Face token in Keys and accept the model terms on Hugging Face.';
    case 'token_sync':
      return 'Check that the sidecar is running, then re-save the Hugging Face token in Keys.';
    case 'unreachable':
      return 'Start the speaker sidecar (./start.sh) and check DIARIZATION_URL in server/.env.';
    case 'timeout':
      return 'The sidecar may be overloaded. Lower DIARIZATION_WINDOW_SECONDS or wait for the model to finish loading.';
    case 'not_configured':
      return 'Add a Hugging Face key in Keys and set DIARIZATION_URL in server/.env.';
    default:
      return undefined;
  }
}

export interface DiarSnapshot {
  enabled: boolean;
  sessionActive: boolean;
  notConfiguredInSession: boolean;
  status: string;
  detail?: string;
  code?: string;
  nextAttemptAt?: number;
  failures?: number;
  lastSuccessAt?: number | null;
  lastError?: ErrorInfo | null;
  health: ServiceReadiness;
  healthDetail?: string | null;
  healthBusy?: boolean;
}

export function diarView(s: DiarSnapshot, now: number): StatusView {
  const lines: string[] = [];
  const recoveredLine = (): void => {
    if (s.lastError) {
      lines.push(
        `Last error (${formatClock(s.lastError.at)}): ${s.lastError.message}${
          s.status === 'connected' || s.status === 'running' ? ' — recovered' : ''
        }`
      );
    }
  };

  if (!s.enabled) {
    lines.push('Speaker labels are turned off. Transcript lines will show "Speaker ?".');
    recoveredLine();
    return { badge: 'off', headline: 'Speaker labels off', lines, tone: 'neutral' };
  }

  if (!s.sessionActive) {
    if (s.health === 'ready') {
      lines.push(s.healthBusy ? 'The sidecar is busy but reachable.' : 'The speaker sidecar is reachable.');
      recoveredLine();
      return { badge: 'ready', headline: 'Ready', lines, tone: 'ok' };
    }
    if (s.health === 'disabled') {
      lines.push('Diarization is not configured.');
      return {
        badge: 'notconfigured',
        headline: 'Not configured',
        lines,
        fix: diarFix('not_configured'),
        tone: 'neutral',
      };
    }
    if (s.health === 'error') {
      lines.push(s.healthDetail ? `Sidecar check failed: ${s.healthDetail}` : 'The sidecar did not answer.');
      recoveredLine();
      return {
        badge: 'error',
        headline: 'Sidecar not reachable',
        lines,
        fix: diarFix('unreachable'),
        tone: 'error',
      };
    }
    lines.push('Checking the speaker sidecar…');
    return { badge: 'disconnected', headline: 'Checking', lines, tone: 'neutral' };
  }

  if (s.notConfiguredInSession) {
    lines.push('Diarization is not configured, so lines will show "Speaker ?".');
    return {
      badge: 'notconfigured',
      headline: 'Not configured',
      lines,
      fix: diarFix('not_configured'),
      tone: 'neutral',
    };
  }

  const succeeded = s.lastSuccessAt ? `Last successful pass: ${formatAgo(s.lastSuccessAt, now)}.` : null;

  switch (s.status) {
    case 'idle':
    case 'starting':
      lines.push(
        s.status === 'starting'
          ? 'Running the first speaker pass. The model may still be loading.'
          : 'Waiting for about 10 s of audio before the first speaker pass.'
      );
      if (s.lastError) recoveredLine();
      return { badge: 'starting', headline: 'Starting', lines, tone: 'neutral' };
    case 'running':
    case 'connected': {
      lines.push(s.status === 'running' ? 'Updating speaker labels now.' : 'Speaker labels are up to date.');
      if (succeeded) lines.push(succeeded);
      recoveredLine();
      return { badge: 'active', headline: 'Active', lines, tone: 'ok' };
    }
    case 'retrying': {
      const wait = secondsUntil(s.nextAttemptAt, now);
      lines.push(s.detail ?? 'The last speaker pass failed.');
      lines.push(wait !== null ? `Next try in about ${wait} s.` : 'Trying again shortly.');
      if (succeeded) lines.push(succeeded);
      return { badge: 'retrying', headline: 'Retrying', lines, fix: diarFix(s.code), tone: 'warn' };
    }
    case 'error': {
      lines.push(s.detail ?? 'Speaker labeling is failing.');
      if (s.failures && s.failures > 1) lines.push(`${s.failures} failed passes in a row.`);
      const wait = secondsUntil(s.nextAttemptAt, now);
      if (wait !== null) lines.push(`Still retrying; next try in about ${wait} s.`);
      if (succeeded) lines.push(succeeded);
      return { badge: 'error', headline: 'Error', lines, fix: diarFix(s.code), tone: 'error' };
    }
    default:
      lines.push('Speaker labeling is not running.');
      recoveredLine();
      return { badge: 'disconnected', headline: 'Offline', lines, tone: 'neutral' };
  }
}

export interface AiSnapshot {
  sessionActive: boolean;
  mock: boolean;
  paused: boolean;
  status: string;
  detail?: string;
  code?: string;
  waitingFor?: string;
  at?: number;
  nextRunAt?: number;
  model?: string;
  requestedModel?: string;
  health: ServiceReadiness;
}

const WAIT_TEXT: Record<string, string> = {
  no_speech: 'Waiting for speech.',
  more_text: 'Waiting for more transcript text.',
  no_new_text: 'No new text since the last analysis.',
  no_prompt: 'Add a prompt to start analysis.',
  backoff: 'Pausing briefly after an error before trying again.',
  in_flight: 'An analysis is already running.',
  next_tick: 'Ready; the next analysis starts shortly.',
};

export function aiView(s: AiSnapshot, now: number): StatusView {
  const lines: string[] = [];

  if (!s.sessionActive) {
    if (s.health === 'ready') {
      lines.push('An AI key is configured. Analysis starts when you resume it during a call.');
      return { badge: 'ready', headline: 'Ready', lines, tone: 'ok' };
    }
    if (s.health === 'mock') {
      lines.push('No AI key is set, so analysis uses mock responses.');
      return { badge: 'mock', headline: 'Mock responses', lines, tone: 'neutral' };
    }
    if (s.health === 'error') {
      lines.push('The backend did not answer.');
      return { badge: 'error', headline: 'Backend unreachable', lines, tone: 'error' };
    }
    lines.push('AI is not configured.');
    return { badge: 'disconnected', headline: 'Offline', lines, tone: 'neutral' };
  }

  if (s.model && s.requestedModel && s.model !== s.requestedModel) {
    lines.push(`Using ${s.model} because ${s.requestedModel} has no key set.`);
  }

  if (s.mock || s.status === 'mock') {
    lines.unshift('No AI key is set, so analysis uses mock responses.');
    return { badge: 'mock', headline: 'Mock responses', lines, tone: 'neutral' };
  }

  if (s.status === 'running') {
    const elapsed = s.at ? Math.max(0, Math.round((now - s.at) / 1000)) : 0;
    lines.unshift(
      elapsed >= 20
        ? `Still waiting for a response (${elapsed} s).`
        : `Waiting for the model${s.model ? ` (${s.model})` : ''}${elapsed > 0 ? `, ${elapsed} s` : ''}.`
    );
    return { badge: 'running', headline: elapsed >= 20 ? 'Still waiting' : 'Running', lines, tone: 'neutral' };
  }

  if (s.paused || s.status === 'paused') {
    lines.unshift('AI is paused. Transcription continues. Resume analysis, or use Run Now.');
    return { badge: 'paused', headline: 'AI is paused', lines, tone: 'warn' };
  }

  if (s.status === 'error') {
    lines.unshift(s.detail ?? 'The last analysis failed.');
    if (s.at) lines.push(`Failed at ${formatClock(s.at)}.`);
    const wait = secondsUntil(s.nextRunAt, now);
    if (wait !== null && wait > 0) lines.push(`Next automatic try in about ${wait} s.`);
    const fix =
      s.code === 'auth' || s.code === 'no_key'
        ? 'Open Keys and check the key for this provider.'
        : s.code === 'model'
        ? 'Choose another model from the model menu.'
        : s.code === 'rate_limit'
        ? 'Check the provider billing or quota page, or pick another model.'
        : undefined;
    return { badge: 'error', headline: 'AI error', lines, fix, tone: 'error' };
  }

  let headline = 'Waiting';
  if (s.status === 'waiting' && s.waitingFor === 'interval') {
    const wait = secondsUntil(s.nextRunAt, now);
    lines.unshift(wait !== null ? `Next analysis in about ${wait} s.` : 'Waiting for the next interval.');
  } else if (s.status === 'waiting' && s.waitingFor && WAIT_TEXT[s.waitingFor]) {
    lines.unshift(WAIT_TEXT[s.waitingFor]);
  } else {
    lines.unshift('Starting up.');
    headline = 'Starting';
  }
  return { badge: 'waiting', headline, lines, tone: 'neutral' };
}
