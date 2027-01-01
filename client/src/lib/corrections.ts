import type { TranscriptChunk } from './types';

export interface CorrectionPatch {
  text?: string;
  speaker?: string | null;
  autoSpeaker?: boolean;
  restore?: boolean;
}

export function applyChunkCorrection(
  chunk: TranscriptChunk,
  patch: CorrectionPatch
): TranscriptChunk | null {
  const next: TranscriptChunk = { ...chunk };

  if (patch.restore) {
    if (typeof next.originalText === 'string') next.text = next.originalText;
    delete next.originalText;
    delete next.edited;
  } else if (patch.text !== undefined) {
    const text = patch.text.trim().slice(0, 20000);
    if (text.length === 0) return null;
    if (text !== next.text) {
      const original = next.originalText ?? next.text;
      next.text = text;
      if (text === original) {
        delete next.originalText;
        delete next.edited;
      } else {
        next.originalText = original;
        next.edited = true;
      }
    }
  }

  if (patch.autoSpeaker) {
    delete next.speakerLocked;
  } else if (patch.speaker !== undefined) {
    next.speaker = patch.speaker === null ? null : patch.speaker.trim().slice(0, 80) || null;
    next.speakerLocked = true;
    delete next.confidence;
    delete next.confidenceReason;
  }
  return next;
}

export function nextChunkId(chunks: TranscriptChunk[]): number {
  let max = 0;
  for (const c of chunks) if (c.id > max) max = c.id;
  return max + 1;
}

export function liveChunks(chunks: TranscriptChunk[]): TranscriptChunk[] {
  return chunks.filter((c) => c.id >= 0);
}

export function mergeDiarizationUpdates(
  chunks: TranscriptChunk[],
  updates: Array<{
    id: number;
    speaker: string | null;
    confidence?: TranscriptChunk['confidence'];
    confidenceReason?: string | null;
  }>
): TranscriptChunk[] {
  if (updates.length === 0) return chunks;
  const byId = new Map(updates.map((u) => [u.id, u]));
  let mutated = false;
  const next = chunks.map((c) => {
    const u = byId.get(c.id);
    if (!u || c.speakerLocked) return c;
    mutated = true;
    return {
      ...c,
      speaker: u.speaker ?? c.speaker,
      confidence: u.confidence,
      confidenceReason: u.confidenceReason ?? null,
    };
  });
  return mutated ? next : chunks;
}
