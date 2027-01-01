// ---------------------------------------------------------------------------
// Deepgram streaming transcription service.
//
// Use ws directly so handshake aborts retain their error listener.
//
// Returns final transcripts with audio-time offsets so the diarization
// pipeline can match speaker labels back to transcript chunks.
//
// Falls back to a mock generator when DEEPGRAM_API_KEY is not set.
// ---------------------------------------------------------------------------

import WebSocket from 'ws';
import { config } from '../config';

export type TranscriptCallback = (chunk: {
  text: string;
  isFinal: boolean;
  timestamp: number;       // wall-clock ms when received
  audioStart: number | null; // seconds, relative to session start (null for partials/mock)
  audioEnd: number | null;
}) => void;

export type StatusCallback = (
  status: 'connecting' | 'connected' | 'disconnected' | 'error'
) => void;

const bytesPerSecond = config.sampleRate * config.bytesPerSample;
const maxPendingBytes = 10 * bytesPerSecond;

function openSocket(): WebSocket {
  const params = new URLSearchParams({
    model: 'nova-3', language: 'en', encoding: 'linear16',
    sample_rate: String(config.sampleRate), channels: '1',
    interim_results: 'true', punctuate: 'true', smart_format: 'true',
  });
  return new WebSocket(`wss://api.deepgram.com/v1/listen?${params}`, {
    headers: { Authorization: `Token ${config.deepgramApiKey}` },
  });
}

export class DeepgramService {
  private socket: WebSocket | null = null;
  private cancelStart?: () => void;
  private retryTimer?: NodeJS.Timeout;
  private mockTimer: NodeJS.Timeout | null = null;
  private receivedBytes = 0;
  private pending: Buffer[] = [];
  private pendingBytes = 0;

  constructor(private readonly createSocket = openSocket) {}

  async start(onTranscript: TranscriptCallback, onStatus: StatusCallback): Promise<void> {
    if (config.useMockDeepgram) {
      this.startMock(onTranscript, onStatus);
      return;
    }

    this.receivedBytes = 0;
    let started = false;
    let failures = 0;
    return new Promise<void>((resolve, reject) => {
      this.cancelStart = () => reject(new Error('Deepgram connection cancelled'));
      const connect = () => {
        this.retryTimer = undefined;
        onStatus('connecting');
        let socket: WebSocket;
        try {
          socket = this.createSocket();
        } catch (error) {
          onStatus('error');
          reject(error);
          return;
        }
        this.socket = socket;
        let failure: Error | undefined;
        let keepAlive: NodeJS.Timeout | undefined;
        let offset = 0;
        let openedAt = 0;
        const deadline = setTimeout(() => {
          failure = new Error('Deepgram connect timed out after 8 seconds');
          socket.terminate();
        }, 8000);

        // Closing a CONNECTING socket emits an asynchronous error before close.
        // Keep this listener installed even when stop() cancels the attempt.
        socket.on('error', error => {
          failure ??= error;
        });
        socket.once('open', () => {
          clearTimeout(deadline);
          if (socket !== this.socket) return;
          openedAt = Date.now();
          // Each new stream starts at zero. Include any discarded audio in
          // the offset so results still align with the session WAV.
          offset = (this.receivedBytes - this.pendingBytes) / bytesPerSecond;
          for (const chunk of this.pending) socket.send(chunk);
          this.pending = [];
          this.pendingBytes = 0;
          keepAlive = setInterval(() => {
            if (socket.readyState === WebSocket.OPEN) socket.send('{"type":"KeepAlive"}');
          }, 4000);
          this.cancelStart = undefined;
          started = true;
          onStatus('connected');
          resolve();
        });
        socket.on('message', data => {
          if (socket !== this.socket) return;
          let message;
          try {
            message = JSON.parse(data.toString());
          } catch {
            console.warn('[Deepgram] Ignoring invalid response');
            return;
          }
          if (message?.type !== 'Results') return;
          const text = message.channel?.alternatives?.[0]?.transcript;
          if (typeof text !== 'string' || !text) return;
          const start = typeof message.start === 'number' ? offset + message.start : null;
          onTranscript({
            text, isFinal: Boolean(message.is_final), timestamp: Date.now(),
            audioStart: start,
            audioEnd: start !== null && typeof message.duration === 'number'
              ? start + message.duration : null,
          });
        });
        socket.once('close', (code, reason) => {
          clearTimeout(deadline);
          clearInterval(keepAlive);
          if (socket !== this.socket) return;
          this.socket = null;
          const error = failure ?? new Error(`Deepgram closed: ${code} ${reason}`);
          console.warn('[Deepgram]', error.message);
          // Retry startup once. Once recording, keep the session alive through
          // outages and reset backoff only after a stable connection.
          if (openedAt && Date.now() - openedAt >= 10000) failures = 0;
          if (!started && (failures || /Unexpected server response: 4(00|01|03)/.test(error.message))) {
            onStatus('error');
            reject(error);
            return;
          }
          const delay = Math.min(1000 * 2 ** failures++, 15000);
          this.retryTimer = setTimeout(connect, delay);
          onStatus('disconnected');
        });
      };
      connect();
    });
  }

  sendAudio(data: Buffer): void {
    if (config.useMockDeepgram || !data.length || (!this.socket && !this.retryTimer)) return;
    this.receivedBytes += data.length;
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(data);
      return;
    }
    this.pending.push(data);
    this.pendingBytes += data.length;
    while (this.pendingBytes > maxPendingBytes) {
      this.pendingBytes -= this.pending.shift()!.length;
    }
  }

  async stop(): Promise<void> {
    this.cancelStart?.();
    this.cancelStart = undefined;
    if (this.mockTimer) clearInterval(this.mockTimer);
    this.mockTimer = null;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.pending = [];
    this.pendingBytes = 0;
    const socket = this.socket;
    this.socket = null;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send('{"type":"CloseStream"}');
      socket.close();
    } else if (socket?.readyState === WebSocket.CONNECTING) {
      socket.terminate();
    }
  }

  // ---------------------------------------------------------------------------
  // Mock mode: generates a generic two-speaker conversation. Useful for local
  // UI development without a Deepgram key.
  // ---------------------------------------------------------------------------
  private startMock(onTranscript: TranscriptCallback, onStatus: StatusCallback): void {
    console.log('[Deepgram] MOCK mode active — generating sample transcript');
    onStatus('connected');

    const mockLines = [
      "Hey, thanks for jumping on. Can you hear me okay?",
      "Yeah, loud and clear. How's your week going so far?",
      "Pretty good. I wanted to walk through the project timeline today.",
      "Sounds good. I have about thirty minutes blocked off.",
      "Perfect. So the first milestone we're targeting is the end of next week.",
      "Got it. What does the team need from me before then?",
      "Mostly sign-off on the design doc, and a yes on the budget.",
      "I can get you the design sign-off by Thursday. Budget I'll have to check with finance.",
      "That works. We can move the budget item to next week if needed.",
      "Cool. Any blockers I should know about right now?",
      "One thing — the API rate limits are tighter than we expected.",
      "Okay, let's add that as an open question for the next sync.",
    ];

    let lineIndex = 0;
    let audioCursor = 0;

    const sendNextLine = () => {
      if (lineIndex >= mockLines.length) {
        clearInterval(this.mockTimer!);
        this.mockTimer = null;
        return;
      }

      const text = mockLines[lineIndex];
      lineIndex++;

      // Partial first
      onTranscript({
        text: text.slice(0, Math.floor(text.length * 0.6)) + '...',
        isFinal: false,
        timestamp: Date.now(),
        audioStart: null,
        audioEnd: null,
      });

      setTimeout(() => {
        const segmentDuration = 4; // fake seconds per line
        onTranscript({
          text,
          isFinal: true,
          timestamp: Date.now(),
          audioStart: audioCursor,
          audioEnd: audioCursor + segmentDuration,
        });
        audioCursor += segmentDuration + 1; // +1s simulated gap
      }, 800);
    };

    setTimeout(() => {
      sendNextLine();
      this.mockTimer = setInterval(sendNextLine, 5000);
    }, 1500);
  }
}
