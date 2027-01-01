// ---------------------------------------------------------------------------
// TranscriptBuffer: stores finalized transcript chunks plus the latest
// partial. Each finalized chunk carries the audio-time range Deepgram
// reported, which lets the diarization pipeline match a chunk to a speaker
// by overlapping audio time.
// ---------------------------------------------------------------------------

export type ConfidenceTier = 'likely' | 'uncertain' | 'unassigned';

export interface TranscriptChunk {
  id: number;
  text: string;
  isFinal: boolean;
  timestamp: number;          // wall-clock ms
  audioStart: number | null;  // seconds from session start
  audioEnd: number | null;
  speaker: string | null;     // user-facing label, e.g. "Speaker 1"
  speakerLocked?: boolean;
  edited?: boolean;
  originalText?: string;
  confidence?: ConfidenceTier;
  confidenceReason?: string | null;
  coverage?: number;
}

export interface PartialChunk {
  text: string;
  timestamp: number;
}

export interface DiarizationAssignment {
  speaker: string | null;
  confidence?: ConfidenceTier;
  reason?: string | null;
  coverage?: number;
}

export interface ChunkPatch {
  text?: string;
  speaker?: string | null;
  autoSpeaker?: boolean;
  restore?: boolean;
}

export interface LoadedChunk {
  id?: number;
  text: string;
  timestamp: number;
  speaker: string | null;
  speakerLocked?: boolean;
  edited?: boolean;
  originalText?: string;
  confidence?: ConfidenceTier;
  confidenceReason?: string | null;
}

export class TranscriptBuffer {
  private finalChunks: TranscriptChunk[] = [];
  private currentPartial: PartialChunk | null = null;
  private nextId = 1;
  private receivedChars = 0;
  private charsSentToReasoning = 0;

  addPartial(text: string, timestamp: number): PartialChunk {
    this.currentPartial = { text, timestamp };
    return this.currentPartial;
  }

  addFinal(input: {
    text: string;
    timestamp: number;
    audioStart: number | null;
    audioEnd: number | null;
    id?: number;
  }): TranscriptChunk {
    const id = typeof input.id === 'number' && input.id >= this.nextId ? input.id : this.nextId;
    this.nextId = id + 1;
    const chunk: TranscriptChunk = {
      id,
      text: input.text,
      isFinal: true,
      timestamp: input.timestamp,
      audioStart: input.audioStart,
      audioEnd: input.audioEnd,
      speaker: null,
    };
    this.finalChunks.push(chunk);
    this.receivedChars += input.text.length;
    this.currentPartial = null;
    return chunk;
  }

  replaceFinalChunks(chunks: LoadedChunk[]): void {
    this.clear();
    for (const input of chunks) {
      const chunk = this.addFinal({
        id: input.id,
        text: input.text,
        timestamp: input.timestamp,
        audioStart: null,
        audioEnd: null,
      });
      chunk.speaker = input.speaker;
      if (input.speakerLocked) chunk.speakerLocked = true;
      if (input.edited && typeof input.originalText === 'string') {
        chunk.edited = true;
        chunk.originalText = input.originalText;
      }
      if (input.confidence) chunk.confidence = input.confidence;
      if (input.confidenceReason) chunk.confidenceReason = input.confidenceReason;
    }
  }

  applySpeakerLabels(label: (chunk: TranscriptChunk) => string | null): number[] {
    const changed: number[] = [];
    for (const chunk of this.finalChunks) {
      if (chunk.speakerLocked) continue;
      const next = label(chunk);
      if (next !== chunk.speaker) {
        chunk.speaker = next;
        changed.push(chunk.id);
      }
    }
    return changed;
  }

  applyDiarization(assign: (chunk: TranscriptChunk) => DiarizationAssignment | null): number[] {
    const changed: number[] = [];
    for (const chunk of this.finalChunks) {
      if (chunk.speakerLocked) continue;
      const next = assign(chunk);
      if (!next) continue;
      const reason = next.reason ?? null;
      const didChange =
        next.speaker !== chunk.speaker ||
        next.confidence !== chunk.confidence ||
        reason !== (chunk.confidenceReason ?? null);
      chunk.speaker = next.speaker;
      chunk.confidence = next.confidence;
      chunk.confidenceReason = reason;
      chunk.coverage = next.coverage;
      if (didChange) changed.push(chunk.id);
    }
    return changed;
  }

  correctChunk(id: number, patch: ChunkPatch): TranscriptChunk | 'invalid' | null {
    const chunk = this.finalChunks.find((c) => c.id === id);
    if (!chunk) return null;

    if (patch.restore) {
      if (typeof chunk.originalText === 'string') {
        chunk.text = chunk.originalText;
      }
      delete chunk.originalText;
      delete chunk.edited;
    } else if (patch.text !== undefined) {
      const text = String(patch.text).trim().slice(0, 20000);
      if (text.length === 0) return 'invalid';
      if (text !== chunk.text) {
        const original = chunk.originalText ?? chunk.text;
        chunk.text = text;
        if (text === original) {
          delete chunk.originalText;
          delete chunk.edited;
        } else {
          chunk.originalText = original;
          chunk.edited = true;
        }
      }
    }

    if (patch.autoSpeaker) {
      delete chunk.speakerLocked;
    } else if (patch.speaker !== undefined) {
      const speaker =
        typeof patch.speaker === 'string' ? patch.speaker.trim().slice(0, 80) || null : null;
      chunk.speaker = speaker;
      chunk.speakerLocked = true;
      chunk.confidence = undefined;
      chunk.confidenceReason = null;
    }
    return chunk;
  }

  getPartial(): PartialChunk | null {
    return this.currentPartial;
  }

  getFinalChunks(): TranscriptChunk[] {
    return [...this.finalChunks];
  }

  getRollingWindow(
    maxChars: number,
    aliases?: Record<string, string>,
    merges?: Record<string, string>
  ): string {
    const joined = this.getFormattedTranscript(aliases, merges);
    if (joined.length <= maxChars) return joined;
    return joined.slice(joined.length - maxChars);
  }

  getFormattedTranscript(
    aliases?: Record<string, string>,
    merges?: Record<string, string>
  ): string {
    const resolveCanonical = (raw: string): string => {
      if (!merges) return raw;
      const seen = new Set<string>();
      let cur = raw;
      for (let i = 0; i < 8; i++) {
        const next = merges[cur];
        if (!next || next === cur || seen.has(next)) return cur;
        seen.add(cur);
        cur = next;
      }
      return cur;
    };

    const formatted = this.finalChunks.map((c) => {
      if (!c.speaker) return c.text;
      const canon = resolveCanonical(c.speaker);
      const alias = aliases?.[canon]?.trim();
      const label = alias && alias.length > 0 ? alias : canon;
      return `${label}: ${c.text}`;
    });
    return formatted.join('\n');
  }

  newCharsSinceLastReasoning(): number {
    return this.receivedChars - this.charsSentToReasoning;
  }

  getReasoningMark(): number {
    return this.charsSentToReasoning;
  }

  markReasoningCalled(): void {
    this.charsSentToReasoning = this.receivedChars;
  }

  restoreReasoningMark(mark: number): void {
    this.charsSentToReasoning = Math.min(mark, this.receivedChars);
  }

  getTotalFinalText(): string {
    return this.finalChunks.map((c) => c.text).join(' ');
  }

  clear(startId = 1): void {
    this.finalChunks = [];
    this.currentPartial = null;
    this.receivedChars = 0;
    this.charsSentToReasoning = 0;
    this.nextId = Number.isFinite(startId) && startId >= 1 ? Math.floor(startId) : 1;
  }

  isEmpty(): boolean {
    return this.finalChunks.length === 0;
  }
}
