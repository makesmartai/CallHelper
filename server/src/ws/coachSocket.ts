import WebSocket from 'ws';
import OpenAI from 'openai';
import { config } from '../config';
import { snapshot, context, instructions, localCue, Turn } from '../lib/coach';
import { wrapPcmAsWav } from '../lib/audioBuffer';
import { DiarizationClient, syncHuggingFaceToken } from '../services/diarization';
import { WhisperLocalService } from '../services/whisperLocal';

// Deliberately separate from saved sessions, LLM logs and Deepgram.
export function coachSocket(ws: WebSocket) {
  const speech = new WhisperLocalService(),
    labels = new DiarizationClient();
  let blocks: Buffer[] = [],
    bytes = 0,
    received = 0,
    words: Turn[] = [];
  let muted = false,
    active = false,
    busy = false,
    started = false,
    me = '',
    cloud = false,
    revision = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let pending: AbortController | undefined,
    lastSent = -1;
  const send = (msg: object) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };
  const fail = (message: string) => {
    send({ type: 'error', message });
    ws.close();
  };
  ws.on('error', () => ws.terminate());
  ws.once('close', () => {
    active = false;
    revision++;
    pending?.abort();
    clearInterval(timer);
    blocks = [];
    words = [];
    void speech.stop();
  });

  async function analyze() {
    if (muted || !active || busy || bytes < 32000) return;
    busy = true;
    const version = revision;
    try {
      const pcm = Buffer.concat(blocks),
        offset = (received - bytes) / 32000;
      const outcome = await labels.diarize(wrapPcmAsWav(pcm, 16000, 1, 16), offset);
      if (!active || version !== revision) return;
      if (!outcome.ok)
        return fail('Speaker labeling failed. Check pyannote access and the local sidecar.');
      const result = outcome.result;
      const data = snapshot(pcm, offset, result.segments, words, me);
      const known = !!me && data.speakers.includes(me);
      send({ type: 'report', ...data, me, cue: known ? localCue(data, me) : null });
      const last = data.lines.filter((l) => l.speaker === me).at(-1);
      if (!known || !cloud || !last || last.end <= lastSent || pending) return;
      lastSent = last.end;
      const controller = new AbortController();
      pending = controller;
      const client = new OpenAI({ apiKey: config.openAiApiKey, timeout: 18000, maxRetries: 0 });
      void client.chat.completions
        .create(
          {
            model: config.openAiModel,
            store: false,
            max_completion_tokens: 1000,
            messages: [
              { role: 'system', content: instructions },
              { role: 'user', content: context(data, me) },
            ],
          },
          { signal: controller.signal },
        )
        .then((res) => {
          const cue = res.choices[0]?.message.content?.trim().split(/\n+/).slice(0, 3);
          if (!cue || cue.length < 2) throw Error();
          if (version === revision) send({ type: 'ai', cue, me });
        })
        .catch(() => {
          if (version === revision)
            send({ type: 'warning', message: 'AI unavailable. Showing local feedback.' });
        })
        .finally(() => {
          if (pending === controller) pending = undefined;
        });
    } catch {
      fail('Analysis failed. Check the local sidecar and try again.');
    } finally {
      busy = false;
    }
  }

  async function begin() {
    if (!config.useDiarization)
      return fail('Set DIARIZATION_URL and the Hugging Face token in Call Copilot first.');
    if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(config.diarizationUrl).hostname))
      return fail('Coach Mode requires a loopback sidecar on this Mac.');
    if (await syncHuggingFaceToken())
      return fail('Cannot reach the local sidecar. Start it and try again.');
    if (ws.readyState !== WebSocket.OPEN) return;
    await speech.start(
      (chunk) => {
        const { audioStart: start, audioEnd: end, text } = chunk;
        if (active && chunk.isFinal && start != null && end != null)
          words.push({ start, end, text });
      },
      (status) => {
        if (active && (status === 'error' || status === 'disconnected'))
          fail('Local transcription disconnected.');
      },
      true,
    );
    if (ws.readyState !== WebSocket.OPEN) return speech.stop();
    active = true;
    send({ type: 'ready', canUseAI: !!config.openAiApiKey, model: config.openAiModel });
    timer = setInterval(() => void analyze(), Math.max(3000, config.diarizationIntervalMs));
  }

  ws.on('message', (raw, binary) => {
    if (binary) {
      if (muted || !active || !Buffer.isBuffer(raw) || raw.length > 32000 || raw.length % 2) return;
      received += raw.length;
      bytes += raw.length;
      blocks.push(raw);
      while (bytes > 60 * 32000) bytes -= blocks.shift()!.length;
      while (words.length && words[0].end < (received - bytes) / 32000) words.shift();
      speech.sendAudio(raw);
      return;
    }
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'begin' && !started) {
        started = true;
        void begin().catch(() => fail('Unable to start local Parakeet. Check your sidecar.'));
      } else if (active && msg.type === 'select' && typeof msg.me === 'string') {
        muted = msg.muted === true;
        me = msg.me;
        cloud = !muted && !!me && msg.cloud === true && !!config.openAiApiKey;
        revision++;
        pending?.abort();
        pending = undefined;
        lastSent = -1;
        void analyze();
      }
    } catch {
      fail('Invalid Coach Mode request.');
    }
  });
}
