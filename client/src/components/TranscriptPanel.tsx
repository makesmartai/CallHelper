import React, { useEffect, useRef, useState } from 'react';
import { TranscriptChunk } from '../lib/types';
import { canonicalLabel, displayLabel } from '../lib/speakers';
import { confidenceFor, needsReview, nextSpeakerLabel, ConfidenceInfo } from '../lib/confidence';

interface TranscriptPanelProps {
  chunks: TranscriptChunk[];
  partialText: string | null;
  livePauseSecs?: number | null;
  aliases: Record<string, string>;
  merges: Record<string, string>;
  /** Raw speaker labels from the full (unfiltered) transcript, for chips/merge. */
  knownRawSpeakers: string[];
  onRenameSpeaker: (rawLabel: string, newName: string) => void;
  onMergeSpeaker: (source: string, target: string) => void;
  speakerFilter?: string | null;
  onClearSpeakerFilter?: () => void;
  diarizationRunning?: boolean;
  onEditChunk?: (id: number, text: string) => void;
  onRestoreChunk?: (id: number) => void;
  onChangeChunkSpeaker?: (id: number, speaker: string | null) => void;
  onAutoChunkSpeaker?: (id: number) => void;
  correctionMessage?: string | null;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

// Color per speaker number, cycling. Keyed to the CANONICAL "Speaker N" label
// so renaming doesn't change a person's color AND merged speakers share one.
const SPEAKER_COLORS = [
  'text-emerald-400',
  'text-sky-400',
  'text-pink-400',
  'text-amber-400',
  'text-violet-400',
  'text-rose-400',
];

function speakerColor(
  rawLabel: string | null,
  merges: Record<string, string>
): string {
  if (!rawLabel) return 'text-gray-500';
  const canon = canonicalLabel(rawLabel, merges);
  const m = canon.match(/(\d+)/);
  if (!m) return 'text-gray-300';
  const idx = (parseInt(m[1], 10) - 1) % SPEAKER_COLORS.length;
  return SPEAKER_COLORS[idx];
}

interface SpeakerChipProps {
  canonLabel: string;
  alias: string | undefined;
  allCanonicals: string[];
  aliases: Record<string, string>;
  onRename: (canonLabel: string, newName: string) => void;
  onMerge: (source: string, target: string) => void;
  isActive: boolean;
  onToggle: () => void;
  onClose: () => void;
}

const SpeakerChip: React.FC<SpeakerChipProps> = ({
  canonLabel,
  alias,
  allCanonicals,
  aliases,
  onRename,
  onMerge,
  isActive,
  onToggle,
  onClose,
}) => {
  const [draft, setDraft] = useState(alias ?? '');
  const inputRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (isActive) {
      setDraft(alias ?? '');
      // Defer focus so the input is mounted before we select it.
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [isActive, alias]);

  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseRef.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isActive]);

  // Color is keyed off the canonical label directly — no need to walk merges
  // again here since the parent already resolved it.
  const color = speakerColor(canonLabel, {});
  const shown = alias && alias.trim().length > 0 ? alias : canonLabel;
  const mergeTargets = allCanonicals.filter((other) => other !== canonLabel);

  const commitRename = () => {
    onRename(canonLabel, draft.trim());
  };

  if (isActive) {
    return (
      <span className="inline-flex items-center gap-1 rounded border border-gray-700 bg-gray-900 px-1 py-0.5">
        <input
          ref={inputRef}
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              commitRename();
              onClose();
            }
          }}
          placeholder={canonLabel}
          className={`bg-gray-800 border border-gray-700 rounded px-2 py-0.5 text-xs font-medium ${color} placeholder-gray-600 focus:outline-none focus:border-emerald-600 w-28`}
        />
        {mergeTargets.length > 0 && (
          <select
            value=""
            onChange={(e) => {
              if (e.target.value) {
                onMerge(canonLabel, e.target.value);
                onClose();
              }
              e.target.value = '';
            }}
            className="bg-gray-800 border border-gray-700 rounded px-1 py-0.5 text-xs text-gray-400 focus:outline-none focus:border-emerald-600 max-w-[140px]"
            title="Merge this speaker into another"
          >
            <option value="">merge into…</option>
            {mergeTargets.map((t) => {
              const targetAlias = aliases[t]?.trim();
              const label =
                targetAlias && targetAlias.length > 0 ? `${targetAlias} (${t})` : t;
              return (
                <option key={t} value={t}>
                  {label}
                </option>
              );
            })}
          </select>
        )}
        <button
          type="button"
          onClick={onClose}
          className="px-1 text-xs text-gray-500 hover:text-gray-300 transition-colors"
          title="Done"
        >
          ×
        </button>
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={onToggle}
      title={`Rename or merge ${canonLabel}. Applies to every line with this label.`}
      className={`px-1.5 py-0 text-xs font-medium ${color} hover:bg-gray-800 rounded transition-colors`}
    >
      {shown}
    </button>
  );
};

const BADGE_CLASS: Record<ConfidenceInfo['kind'], string> = {
  set_by_you: 'bg-emerald-950 text-emerald-300 border-emerald-800',
  likely: 'bg-gray-800 text-gray-400 border-gray-700',
  uncertain: 'bg-amber-950 text-amber-300 border-amber-800',
  unassigned: 'bg-gray-800 text-gray-300 border-gray-600',
};

export const TranscriptPanel: React.FC<TranscriptPanelProps> = ({
  chunks,
  partialText,
  livePauseSecs,
  aliases,
  merges,
  knownRawSpeakers,
  onRenameSpeaker,
  onMergeSpeaker,
  speakerFilter,
  onClearSpeakerFilter,
  diarizationRunning = false,
  onEditChunk,
  onRestoreChunk,
  onChangeChunkSpeaker,
  onAutoChunkSpeaker,
  correctionMessage,
}) => {
  const bodyRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const stickRef = useRef(true);
  const reviewCursorRef = useRef(-1);
  const [activeChip, setActiveChip] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!stickRef.current || editingId !== null) return;
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chunks, partialText, livePauseSecs, editingId]);

  const onBodyScroll = () => {
    const el = bodyRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };

  const isEmpty = chunks.length === 0 && !partialText;
  const knownCanonicals = Array.from(
    new Set(knownRawSpeakers.map((s) => canonicalLabel(s, merges)))
  );

  const infos = new Map<number, ConfidenceInfo | null>();
  const reviewIds: number[] = [];
  for (const chunk of chunks) {
    const info = confidenceFor(chunk, now, diarizationRunning);
    infos.set(chunk.id, info);
    if (needsReview(info)) reviewIds.push(chunk.id);
  }

  const jumpToNextReview = () => {
    if (reviewIds.length === 0) return;
    reviewCursorRef.current = (reviewCursorRef.current + 1) % reviewIds.length;
    const id = reviewIds[reviewCursorRef.current];
    stickRef.current = false;
    lineRefs.current.get(id)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const beginEdit = (id: number, text: string) => {
    setEditingId(id);
    setDraft(text);
  };
  const cancelEdit = () => setEditingId(null);
  const saveEdit = (id: number, original: string) => {
    const trimmed = draft.trim();
    if (trimmed.length > 0 && trimmed !== original) onEditChunk?.(id, trimmed);
    setEditingId(null);
  };

  const canCorrect = Boolean(onEditChunk && onChangeChunkSpeaker);

  return (
    <div className="panel h-full">
      <div className="panel-header flex-wrap gap-y-1">
        <div className="flex items-center gap-2">
          <span className="panel-title">Live Transcript</span>
          {speakerFilter && (
            <button
              type="button"
              onClick={onClearSpeakerFilter}
              className="rounded bg-emerald-950 px-2 py-0.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-900 transition-colors"
              title="Clear speaker filter"
            >
              {displayLabel(speakerFilter, merges, aliases) ?? speakerFilter} only ×
            </button>
          )}
          {reviewIds.length > 0 && (
            <button
              type="button"
              onClick={jumpToNextReview}
              className="rounded bg-amber-950 px-2 py-0.5 text-[11px] font-medium text-amber-300 hover:bg-amber-900 transition-colors"
              title="Lines where the speaker is uncertain or unassigned. Click to jump to the next one."
            >
              {reviewIds.length} to review ↓
            </button>
          )}
        </div>
        <span className="text-xs text-gray-500 flex items-center gap-1 flex-wrap">
          {chunks.filter((c) => c.id >= 0).length} segments
          {knownCanonicals.length > 0 && (
            <>
              <span className="text-gray-700">·</span>
              {knownCanonicals.map((canon) => (
                <SpeakerChip
                  key={canon}
                  canonLabel={canon}
                  alias={aliases[canon]}
                  allCanonicals={knownCanonicals}
                  aliases={aliases}
                  onRename={onRenameSpeaker}
                  onMerge={onMergeSpeaker}
                  isActive={activeChip === canon}
                  onToggle={() =>
                    setActiveChip((prev) => (prev === canon ? null : canon))
                  }
                  onClose={() => setActiveChip(null)}
                />
              ))}
              <span className="text-gray-700 italic">(rename or merge: all lines)</span>
            </>
          )}
        </span>
      </div>
      <div
        ref={bodyRef}
        onScroll={onBodyScroll}
        className="panel-body space-y-2 text-sm leading-relaxed"
      >
        {correctionMessage && (
          <div role="status" className="rounded bg-gray-800 px-2 py-1 text-xs text-amber-300">
            {correctionMessage}
          </div>
        )}
        {isEmpty && (
          <p className="text-gray-600 italic text-center mt-8">
            {speakerFilter
              ? 'No transcript segments match this speaker.'
              : 'Transcript will appear here once listening begins…'}
          </p>
        )}

        {chunks.map((chunk, i) => {
          const isPause = chunk.text.startsWith('⏸');
          if (isPause) {
            return (
              <div key={`pause-${i}`} className="flex items-center gap-2 my-1">
                <span className="text-gray-700 text-xs font-mono shrink-0 w-16 text-right">
                  {formatTime(chunk.timestamp)}
                </span>
                <span className="flex-1 border-t border-dashed border-gray-700" />
                <span className="text-xs text-amber-600/80 font-mono shrink-0">{chunk.text}</span>
                <span className="flex-1 border-t border-dashed border-gray-700" />
              </div>
            );
          }
          const color = speakerColor(chunk.speaker, merges);
          const shown = displayLabel(chunk.speaker, merges, aliases);
          const info = infos.get(chunk.id) ?? null;
          const showBadge = info && info.kind !== 'likely';
          const editing = editingId === chunk.id;
          return (
            <div
              key={chunk.id || `c-${i}`}
              ref={(el) => {
                if (el) lineRefs.current.set(chunk.id, el);
                else lineRefs.current.delete(chunk.id);
              }}
              className={`group flex gap-2 rounded ${
                info && needsReview(info) ? 'border-l-2 border-amber-700 pl-1' : ''
              }`}
            >
              <span className="text-gray-600 text-xs font-mono pt-0.5 shrink-0 w-16 text-right">
                {formatTime(chunk.timestamp)}
              </span>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span
                    className={`text-[11px] font-semibold uppercase tracking-wider ${color} transition-colors`}
                    title={info?.reason}
                  >
                    {shown ?? <span className="text-gray-700">Speaker ?</span>}
                  </span>
                  {showBadge && info && (
                    <span
                      className={`rounded border px-1 text-[10px] leading-4 ${BADGE_CLASS[info.kind]}`}
                      title={info.reason}
                    >
                      {info.label}
                    </span>
                  )}
                  {chunk.edited && (
                    <span
                      className="rounded border border-sky-900 bg-sky-950 px-1 text-[10px] leading-4 text-sky-300"
                      title={`Original: ${chunk.originalText ?? ''}`}
                    >
                      Edited
                    </span>
                  )}
                  {canCorrect && !editing && chunk.id > 0 && (
                    <span className="ml-auto flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                      <button
                        type="button"
                        onClick={() => beginEdit(chunk.id, chunk.text)}
                        className="text-[11px] text-gray-500 hover:text-gray-200"
                        title="Edit the text of this line only"
                      >
                        Edit
                      </button>
                      <select
                        value=""
                        aria-label="Change speaker for this line"
                        title="Change the speaker for this line only"
                        onChange={(e) => {
                          const value = e.target.value;
                          e.target.value = '';
                          if (value === '__auto__') onAutoChunkSpeaker?.(chunk.id);
                          else if (value === '__new__')
                            onChangeChunkSpeaker?.(chunk.id, nextSpeakerLabel(knownRawSpeakers));
                          else if (value) onChangeChunkSpeaker?.(chunk.id, value);
                        }}
                        className="bg-gray-800 border border-gray-700 rounded px-1 text-[11px] text-gray-400 max-w-[120px]"
                      >
                        <option value="">speaker…</option>
                        {knownCanonicals.map((canon) => (
                          <option key={canon} value={canon}>
                            {displayLabel(canon, merges, aliases) ?? canon}
                          </option>
                        ))}
                        <option value="__new__">New speaker</option>
                        {chunk.speakerLocked && <option value="__auto__">Use automatic label</option>}
                      </select>
                    </span>
                  )}
                </div>
                {editing ? (
                  <div className="mt-1 space-y-1">
                    <textarea
                      value={draft}
                      autoFocus
                      rows={Math.min(6, Math.max(2, Math.ceil(draft.length / 80)))}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') cancelEdit();
                        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) saveEdit(chunk.id, chunk.text);
                      }}
                      className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1 text-sm text-gray-200 focus:outline-none focus:border-emerald-600"
                    />
                    <div className="flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => saveEdit(chunk.id, chunk.text)}
                        disabled={draft.trim().length === 0}
                        className="px-2 py-0.5 rounded bg-emerald-700 text-white hover:bg-emerald-600 disabled:opacity-40"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={cancelEdit}
                        className="px-2 py-0.5 rounded bg-gray-700 text-gray-200 hover:bg-gray-600"
                      >
                        Cancel
                      </button>
                      {chunk.edited && (
                        <button
                          type="button"
                          onClick={() => {
                            onRestoreChunk?.(chunk.id);
                            setEditingId(null);
                          }}
                          className="text-gray-400 hover:text-gray-200 underline"
                        >
                          Restore original
                        </button>
                      )}
                      <span className="text-gray-600">Ctrl+Enter to save</span>
                    </div>
                  </div>
                ) : (
                  <p className="text-gray-200">{chunk.text}</p>
                )}
              </div>
            </div>
          );
        })}

        {partialText && (
          <div className="flex gap-2 opacity-60">
            <span className="text-gray-600 text-xs font-mono pt-0.5 shrink-0 w-16 text-right">…</span>
            <p className="text-gray-400 italic">{partialText}</p>
          </div>
        )}

        {livePauseSecs != null && livePauseSecs > 0 && (
          <div className="flex items-center gap-2 animate-pulse">
            <span className="text-gray-700 text-xs font-mono shrink-0 w-16 text-right">now</span>
            <span className="flex-1 border-t border-dashed border-amber-800/50" />
            <span className="text-xs text-amber-500/70 font-mono shrink-0">⏸ {livePauseSecs}s…</span>
            <span className="flex-1 border-t border-dashed border-amber-800/50" />
          </div>
        )}

        <div ref={bottomRef} />
      </div>
    </div>
  );
};
