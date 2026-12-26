import type { TranscriptChunk } from './types';

export type ConfidenceKind = 'set_by_you' | 'likely' | 'uncertain' | 'unassigned';

export interface ConfidenceInfo {
  kind: ConfidenceKind;
  label: string;
  reason: string;
}

export const UNASSIGNED_AFTER_MS = 30_000;

export function confidenceFor(
  chunk: TranscriptChunk,
  now: number,
  diarizationRunning: boolean
): ConfidenceInfo | null {
  if (chunk.id < 0) return null;
  if (chunk.speakerLocked) {
    return { kind: 'set_by_you', label: 'Set by you', reason: 'You chose this speaker. Later passes will not change it.' };
  }
  if (!diarizationRunning && !chunk.confidence) return null;
  if (!chunk.speaker) {
    if (chunk.confidence === 'unassigned') {
      return {
        kind: 'unassigned',
        label: 'Unassigned',
        reason: chunk.confidenceReason ?? 'No speaker could be matched to this line.',
      };
    }
    if (now - chunk.timestamp > UNASSIGNED_AFTER_MS) {
      return { kind: 'unassigned', label: 'Unassigned', reason: 'No speaker has been matched to this line yet.' };
    }
    return null;
  }
  if (chunk.confidence === 'uncertain') {
    return {
      kind: 'uncertain',
      label: 'Uncertain',
      reason: chunk.confidenceReason ?? 'The speaker for this line is uncertain.',
    };
  }
  if (chunk.confidence === 'likely') {
    return { kind: 'likely', label: 'Likely', reason: 'The detected speaker matches this line well.' };
  }
  return null;
}

export function needsReview(info: ConfidenceInfo | null): boolean {
  return info?.kind === 'uncertain' || info?.kind === 'unassigned';
}

export function nextSpeakerLabel(labels: string[]): string {
  let max = 0;
  for (const label of labels) {
    const m = label.match(/^Speaker (\d+)$/);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return `Speaker ${max + 1}`;
}
