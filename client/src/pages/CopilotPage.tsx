import { Resources } from '../components/Resources';
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { TranscriptPanel } from '../components/TranscriptPanel';
import { NotesPanel } from '../components/NotesPanel';
import { SpeakersPanel } from '../components/SpeakersPanel';
import { MicStatusBadge } from '../components/MicStatusBadge';
import {
  ModelCatalogResponse,
  PROVIDER_LABELS,
  buildOptions,
  catalogSummary,
  fetchModelCatalog,
  isValidModelId,
  optionLabel,
} from '../lib/modelOptions';
import { StatusBadge } from '../components/StatusBadge';
import { StatusDetails } from '../components/StatusDetails';
import { KeysDialog } from '../components/KeysDialog';
import {
  getKeyStatus,
  needsInitialSetup,
  isKeysDismissed,
  KeyStatusMap,
  loadSavedKeys,
  postKeys,
  SavedKeys,
  setKeysDismissed,
  storeKeys,
} from '../lib/apiKeys';
import { startAudioCapture, AudioCapture, wsClient } from '../lib/ws';
import {
  listAudioInputDevices,
  getStoredMicDeviceId,
  storeMicDeviceId,
  type AudioInputDevice,
} from '../lib/audioDevices';
import { AppState, TranscriptChunk, ServerMessage, LlmLogEntry } from '../lib/types';
import {
  aiView,
  diarView,
  BadgeStatus,
  ErrorInfo,
  ServiceReadiness,
  formatClock,
} from '../lib/serviceStatus';
import { useMicTest } from '../lib/useMicTest';
import { publishMicLevel } from '../lib/micLevelStore';
import {
  formatUsd,
  PRICES_AS_OF,
  priceFor,
  projectHourly,
  sessionCost,
} from '../lib/analysisCost';
import {
  applyChunkCorrection,
  CorrectionPatch,
  liveChunks,
  mergeDiarizationUpdates,
  nextChunkId,
} from '../lib/corrections';
import { applyMerge, applyUnmerge, canonicalLabel } from '../lib/speakers';
import {
  API_BASE,
  LOCAL_AUTOSAVE_SCHEMA,
  saveLocalSnapshot,
  loadLocalSnapshot,
  clearLocalSnapshot,
  mergeAutosaveFromServer,
  concatArrayBuffers,
  normalizeChunks,
  type LocalSessionSnapshot,
} from '../lib/sessionAutosave';

const SPEAKER_ALIASES_KEY = 'copilot_speaker_aliases';
const SPEAKER_MERGES_KEY = 'copilot_speaker_merges';
const NOTES_KEY = 'copilot_notes';
const DIARIZATION_ENABLED_KEY = 'copilot_diarization_enabled';
const WS_LOST_MESSAGE =
  'Connection to the backend was lost and the microphone was stopped. Reconnecting automatically; start a new session when WS shows Connected.';
const ANALYSIS_INTERVAL_KEY = 'copilot_analysis_interval_ms';
const ANALYSIS_INTERVALS = [
  { ms: 3000, label: '3 s' },
  { ms: 10000, label: '10 s' },
  { ms: 30000, label: '30 s' },
  { ms: 60000, label: '60 s' },
] as const;

interface HealthServices {
  asr: ServiceReadiness;
  openai: ServiceReadiness;
  diarization: ServiceReadiness;
  diarDetail: string | null;
  diarBusy: boolean;
}

interface DiarInfo {
  status: string;
  detail?: string;
  code?: string;
  nextAttemptAt?: number;
  failures?: number;
  lastSuccessAt: number | null;
  lastError: ErrorInfo | null;
}

interface AiInfo {
  status: string;
  detail?: string;
  code?: string;
  waitingFor?: string;
  at?: number;
  nextRunAt?: number;
  model?: string;
  requestedModel?: string;
}

const INITIAL_DIAR: DiarInfo = {
  status: 'disconnected',
  lastSuccessAt: null,
  lastError: null,
};
const INITIAL_AI: AiInfo = { status: 'waiting' };

function readinessToBadge(
  readiness: ServiceReadiness
): 'ready' | 'mock' | 'disconnected' | 'error' {
  if (readiness === 'ready') return 'ready';
  if (readiness === 'mock') return 'mock';
  if (readiness === 'error') return 'error';
  return 'disconnected';
}
const OPENAI_MODEL_KEY = 'copilot_openai_model';

function encodeWav(chunks: ArrayBuffer[]): Blob {
  const totalSamples = chunks.reduce((n, b) => n + b.byteLength / 2, 0);
  const dataBytes = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  const sampleRate = 16000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (const chunk of chunks) {
    const src = new Uint8Array(chunk);
    new Uint8Array(buffer).set(src, offset);
    offset += src.byteLength;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

// ---------------------------------------------------------------------------
// Drag handle between resizable panels
// ---------------------------------------------------------------------------
function ResizeHandle({ axis }: { axis: 'x' | 'y' }) {
  const isX = axis === 'x';
  return (
    <PanelResizeHandle
      className={`group relative shrink-0 flex items-center justify-center outline-none ${
        isX ? 'w-3 cursor-col-resize' : 'h-3 cursor-row-resize'
      }`}
    >
      <div
        className={`rounded-full bg-gray-800 transition-colors group-hover:bg-emerald-700 group-data-[resize-handle-state=drag]:bg-emerald-600 ${
          isX ? 'h-10 w-1' : 'h-1 w-10'
        }`}
      />
    </PanelResizeHandle>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------
export default function CopilotPage() {
  const [appState, setAppState] = useState<AppState>('idle');
  const [wsConnected, setWsConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadMessage, setUploadMessage] = useState('');
  const audioUploadInputRef = useRef<HTMLInputElement>(null);
  const [mockMode, setMockMode] = useState({ deepgram: false, openai: false, diarization: false });
  const [serviceHealth, setServiceHealth] = useState<HealthServices>({
    asr: 'unknown',
    openai: 'unknown',
    diarization: 'unknown',
    diarDetail: null,
    diarBusy: false,
  });
  const [restoreOffer, setRestoreOffer] = useState<LocalSessionSnapshot | null>(null);
  const [keysStatus, setKeysStatus] = useState<KeyStatusMap | null>(null);
  const [keysOpen, setKeysOpen] = useState(false);
  const [keysSaving, setKeysSaving] = useState(false);
  const [keysError, setKeysError] = useState<string | null>(null);
  const [deepgramStatus, setDeepgramStatus] = useState('disconnected');
  const [diar, setDiar] = useState<DiarInfo>(INITIAL_DIAR);
  const setDiarStatus = useCallback((status: string) => {
    setDiar((prev) => ({ ...prev, status }));
  }, []);
  const [aiInfo, setAiInfo] = useState<AiInfo>(INITIAL_AI);
  const [aiNotice, setAiNotice] = useState<string | null>(null);
  const aiNoticeTimerRef = useRef<number | null>(null);
  const [correctionMessage, setCorrectionMessage] = useState<string | null>(null);
  const correctionTimerRef = useRef<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [noSignal, setNoSignal] = useState(false);
  const lastSignalAtRef = useRef<number>(Date.now());
  const [analysisIntervalMs, setAnalysisIntervalMs] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(ANALYSIS_INTERVAL_KEY));
      return ANALYSIS_INTERVALS.some((o) => o.ms === saved) ? saved : 3000;
    } catch {
      return 3000;
    }
  });
  const [diarizationEnabled, setDiarizationEnabled] = useState(() => {
    try {
      const raw = localStorage.getItem(DIARIZATION_ENABLED_KEY);
      if (raw === null) return true;
      return raw !== 'false';
    } catch {
      return true;
    }
  });
  const [numSpeakers, setNumSpeakers] = useState(0);
  const [sessionId, setSessionId] = useState<string | null>(null);

  const [transcriptChunks, setTranscriptChunks] = useState<TranscriptChunk[]>([]);
  const [partialText, setPartialText] = useState<string | null>(null);
  const [speakerFilter, setSpeakerFilter] = useState<string | null>(null);

  const [prompt, setPrompt] = useState(
    "Summarize what has been said so far. Note any decisions, action items, or open questions."
  );
  const [savedPrompts, setSavedPrompts] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('copilot_saved_prompts');
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });
  const [analysisResults, setAnalysisResults] = useState<Array<{ result: string; timestamp: number }>>([]);
  const [llmLogEntries, setLlmLogEntries] = useState<LlmLogEntry[]>([]);
  const [logPaneOpen, setLogPaneOpen] = useState(false);
  const [expandedLogIds, setExpandedLogIds] = useState<Set<number>>(new Set());
  const [isSummarizing, setIsSummarizing] = useState(false);
  const [summaryMessage, setSummaryMessage] = useState<string | null>(null);
  const [openAiModel, setOpenAiModel] = useState(() => {
    try {
      const saved = localStorage.getItem(OPENAI_MODEL_KEY);
      return saved && isValidModelId(saved) ? saved : 'gpt-5.6-terra';
    } catch {
      return 'gpt-5.6-terra';
    }
  });
  const [modelCatalog, setModelCatalog] = useState<ModelCatalogResponse | null>(null);
  const [modelCatalogLoading, setModelCatalogLoading] = useState(true);
  const [customModelOpen, setCustomModelOpen] = useState(false);
  const [customModelText, setCustomModelText] = useState('');
  const [livePauseSecs, setLivePauseSecs] = useState<number | null>(null);
  // AI analysis is OFF by default — the user opts in via the Resume button
  // or fires single passes via Run Now.
  const [analysisPaused, setAnalysisPaused] = useState(true);

  const [speakerAliases, setSpeakerAliases] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem(SPEAKER_ALIASES_KEY);
      return raw ? (JSON.parse(raw) as Record<string, string>) : {};
    } catch {
      return {};
    }
  });
  const [speakerMerges, setSpeakerMerges] = useState<Record<string, string>>(() => {
    try {
      const raw = localStorage.getItem(SPEAKER_MERGES_KEY);
      return raw ? (JSON.parse(raw) as Record<string, string>) : {};
    } catch {
      return {};
    }
  });
  const [notes, setNotes] = useState<string>(() => {
    try {
      return localStorage.getItem(NOTES_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [micDevices, setMicDevices] = useState<AudioInputDevice[]>([]);
  const [selectedMicDeviceId, setSelectedMicDeviceId] = useState<string>(
    () => getStoredMicDeviceId() ?? ''
  );
  const [activeMicLabel, setActiveMicLabel] = useState<string | null>(null);

  const audioCaptureRef = useRef<AudioCapture | null>(null);
  const micTest = useMicTest(selectedMicDeviceId);
  const cancelMicTest = micTest.cancel;
  const buildCaptureOptions = useCallback(
    (deviceId?: string) => ({
      deviceId: deviceId || undefined,
      onLevel: (stats: { rms: number; peak: number }) => {
        publishMicLevel(stats);
        if (stats.peak > 0) lastSignalAtRef.current = Date.now();
      },
      onTrackEnded: () => {
        setNoSignal(true);
        setError('The microphone was disconnected. Stop the session and pick a microphone to continue.');
      },
    }),
    []
  );
  const audioChunksRef = useRef<ArrayBuffer[]>([]);
  const startTimeoutRef = useRef<number | null>(null);
  const promptDebounceRef = useRef<number | null>(null);
  const analysisBottomRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastSpeechAtRef = useRef<number>(0);
  const pauseCheckIntervalRef = useRef<number | null>(null);
  const pauseForcedRef = useRef<boolean>(false);
  const notesDebounceRef = useRef<number | null>(null);
  // Mirrors of the latest aliases / merges / notes so callbacks with stable
  // identity (e.g. handleServerMessage) can read current values without
  // re-binding.
  const speakerAliasesRef = useRef<Record<string, string>>(speakerAliases);
  const speakerMergesRef = useRef<Record<string, string>>(speakerMerges);
  const notesRef = useRef<string>(notes);
  const analysisPausedRef = useRef<boolean>(analysisPaused);
  const diarizationEnabledRef = useRef<boolean>(diarizationEnabled);

  useEffect(() => {
    speakerAliasesRef.current = speakerAliases;
  }, [speakerAliases]);
  useEffect(() => {
    speakerMergesRef.current = speakerMerges;
  }, [speakerMerges]);
  useEffect(() => {
    notesRef.current = notes;
  }, [notes]);
  useEffect(() => {
    analysisPausedRef.current = analysisPaused;
  }, [analysisPaused]);
  useEffect(() => {
    diarizationEnabledRef.current = diarizationEnabled;
  }, [diarizationEnabled]);
  useEffect(() => {
    setSpeakerFilter((current) =>
      current ? canonicalLabel(current, speakerMerges) : null
    );
  }, [speakerMerges]);

  const refreshMicDevices = useCallback(async () => {
    try {
      const devices = await listAudioInputDevices();
      setMicDevices(devices);
      setSelectedMicDeviceId((current) => {
        if (current && devices.some((device) => device.deviceId === current)) {
          return current;
        }
        const stored = getStoredMicDeviceId();
        if (stored && devices.some((device) => device.deviceId === stored)) {
          return stored;
        }
        return devices[0]?.deviceId ?? '';
      });
    } catch {
      // ignore enumerate failures
    }
  }, []);

  useEffect(() => {
    void refreshMicDevices();
    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices?.addEventListener) return;
    const onDeviceChange = () => {
      void refreshMicDevices();
    };
    mediaDevices.addEventListener('devicechange', onDeviceChange);
    return () => mediaDevices.removeEventListener('devicechange', onDeviceChange);
  }, [refreshMicDevices]);

  const refreshServiceHealth = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/health`);
      if (!res.ok) return;
      const data = (await res.json()) as {
        mockMode?: { deepgram: boolean; openai: boolean; diarization: boolean };
        services?: {
          asr?: { status?: ServiceReadiness };
          openai?: { status?: ServiceReadiness };
          diarization?: { status?: ServiceReadiness; detail?: string | null; busy?: boolean };
        };
      };
      if (data.mockMode) {
        setMockMode(data.mockMode);
      }
      setServiceHealth({
        asr: data.services?.asr?.status ?? 'unknown',
        openai: data.services?.openai?.status ?? 'unknown',
        diarization: data.services?.diarization?.status ?? 'unknown',
        diarDetail: data.services?.diarization?.detail ?? null,
        diarBusy: data.services?.diarization?.busy === true,
      });
    } catch {
      setServiceHealth({
        asr: 'error',
        openai: 'error',
        diarization: 'error',
        diarDetail: 'The backend did not answer.',
        diarBusy: false,
      });
    }
  }, []);

  useEffect(() => {
    void refreshServiceHealth();
    const interval = window.setInterval(() => {
      void refreshServiceHealth();
    }, 10000);
    return () => window.clearInterval(interval);
  }, [refreshServiceHealth]);

  useEffect(() => {
    let cancelled = false;
    const initKeys = async () => {
      const saved = loadSavedKeys();
      const posted = Object.keys(saved).length > 0 ? await postKeys(saved) : null;
      const status = posted?.keys ?? (await getKeyStatus());
      if (cancelled) return;
      if (posted) void refreshServiceHealth();
      if (status) {
        setKeysStatus(status);
        if (needsInitialSetup(status) && !isKeysDismissed()) setKeysOpen(true);
      }
    };
    void initKeys();
    return () => {
      cancelled = true;
    };
  }, [refreshServiceHealth]);

  const handleSaveKeys = useCallback(
    async (values: SavedKeys) => {
      if (Object.keys(values).length === 0) {
        setKeysDismissed(true);
        setKeysOpen(false);
        return;
      }
      setKeysSaving(true);
      setKeysError(null);
      storeKeys(values);
      const result = await postKeys(values);
      setKeysSaving(false);
      if (!result) {
        setKeysError('Could not reach the server. The keys are saved in this browser and will be sent on the next page load.');
        return;
      }
      setKeysStatus(result.keys);
      void loadModelCatalog(true);
      if (result.sidecarError) {
        setKeysError(`Saved, but the speaker sidecar did not accept the Hugging Face token: ${result.sidecarError}`);
        return;
      }
      setKeysDismissed(true);
      setKeysOpen(false);
      void refreshServiceHealth();
    },
    [refreshServiceHealth]
  );

  const handleContinueWithoutKeys = useCallback(() => {
    setKeysDismissed(true);
    setKeysOpen(false);
  }, []);

  const sendAudioChunk = useCallback((buffer: ArrayBuffer) => {
    audioChunksRef.current.push(buffer.slice(0));
    wsClient.sendAudio(buffer);
  }, []);

  const ensureMicLabels = useCallback(async () => {
    const needsPermission =
      micDevices.length === 0 ||
      micDevices.every((device) => device.label.startsWith('Microphone '));
    if (!needsPermission) return;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      await refreshMicDevices();
    } catch {
      // user denied or hardware unavailable
    }
  }, [micDevices, refreshMicDevices]);

  const autosaveStateRef = useRef({
    sessionId: null as string | null,
    appState: 'idle' as AppState,
    transcriptChunks: [] as TranscriptChunk[],
    partialText: null as string | null,
    prompt: '',
    analysisResults: [] as Array<{ result: string; timestamp: number }>,
    llmLogEntries: [] as LlmLogEntry[],
    speakerAliases: {} as Record<string, string>,
    speakerMerges: {} as Record<string, string>,
    notes: '',
    analysisPaused: true,
    mockMode: { deepgram: false, openai: false, diarization: false },
  });

  useEffect(() => {
    autosaveStateRef.current = {
      sessionId,
      appState,
      transcriptChunks,
      partialText,
      prompt,
      analysisResults,
      llmLogEntries,
      speakerAliases,
      speakerMerges,
      notes,
      analysisPaused,
      mockMode,
    };
  }, [
    sessionId,
    appState,
    transcriptChunks,
    partialText,
    prompt,
    analysisResults,
    llmLogEntries,
    speakerAliases,
    speakerMerges,
    notes,
    analysisPaused,
    mockMode,
  ]);

  const flushLocalSnapshot = useCallback(async () => {
    const s = autosaveStateRef.current;
    if (s.appState !== 'listening' && s.appState !== 'stopping') return;
    let audioPcm: ArrayBuffer | undefined;
    try {
      if (audioChunksRef.current.length > 0) {
        audioPcm = concatArrayBuffers(audioChunksRef.current);
      }
    } catch {
      audioPcm = undefined;
    }
    await saveLocalSnapshot({
      schemaVersion: LOCAL_AUTOSAVE_SCHEMA,
      updatedAt: Date.now(),
      sessionId: s.sessionId,
      wasListening: s.appState === 'listening' || s.appState === 'stopping',
      transcriptChunks: s.transcriptChunks,
      partialText: s.partialText,
      prompt: s.prompt,
      analysisResults: s.analysisResults,
      llmLogEntries: s.llmLogEntries,
      speakerAliases: s.speakerAliases,
      speakerMerges: s.speakerMerges,
      notes: s.notes,
      analysisPaused: s.analysisPaused,
      mockMode: s.mockMode,
      audioPcm,
    });
  }, []);

  const flushRef = useRef<() => void>(() => {});
  useEffect(() => {
    flushRef.current = () => {
      void flushLocalSnapshot();
    };
  }, [flushLocalSnapshot]);

  useEffect(() => {
    if (appState !== 'listening' && appState !== 'stopping') return;
    const id = window.setInterval(() => flushRef.current(), 15000);
    return () => window.clearInterval(id);
  }, [appState]);

  useEffect(() => {
    const onHide = () => flushRef.current();
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, []);

  const transcriptAutosaveDebounceRef = useRef<number | null>(null);
  useEffect(() => {
    if (appState !== 'listening') return;
    if (transcriptAutosaveDebounceRef.current !== null) {
      window.clearTimeout(transcriptAutosaveDebounceRef.current);
    }
    transcriptAutosaveDebounceRef.current = window.setTimeout(() => {
      flushRef.current();
    }, 2500);
    return () => {
      if (transcriptAutosaveDebounceRef.current !== null) {
        window.clearTimeout(transcriptAutosaveDebounceRef.current);
        transcriptAutosaveDebounceRef.current = null;
      }
    };
  }, [transcriptChunks, appState]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const snap = await loadLocalSnapshot();
      if (cancelled || !snap) return;
      if (snap.schemaVersion !== LOCAL_AUTOSAVE_SCHEMA) return;
      const hasPayload =
        snap.transcriptChunks.length > 0 ||
        snap.analysisResults.length > 0 ||
        (snap.audioPcm !== undefined && snap.audioPcm.byteLength > 0);
      if (!hasPayload) return;
      let merged = snap;
      if (snap.sessionId) {
        merged = await mergeAutosaveFromServer(snap.sessionId, snap);
      }
      if (cancelled) return;
      setRestoreOffer(merged);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const applyRestore = useCallback((snap: LocalSessionSnapshot) => {
    setTranscriptChunks(snap.transcriptChunks);
    setPartialText(snap.partialText);
    setSpeakerFilter(null);
    setPrompt(snap.prompt);
    setAnalysisResults(snap.analysisResults);
    setLlmLogEntries(snap.llmLogEntries);
    if (snap.llmLogEntries.length > 0) {
      setLogPaneOpen(true);
    }
    setSpeakerAliases(snap.speakerAliases);
    setSpeakerMerges(snap.speakerMerges);
    setNotes(snap.notes);
    try {
      localStorage.setItem(SPEAKER_ALIASES_KEY, JSON.stringify(snap.speakerAliases));
      localStorage.setItem(SPEAKER_MERGES_KEY, JSON.stringify(snap.speakerMerges));
      localStorage.setItem(NOTES_KEY, snap.notes);
    } catch {
      /* ignore */
    }
    setAnalysisPaused(snap.analysisPaused);
    setMockMode(snap.mockMode);
    setSessionId(snap.sessionId);
    if (snap.audioPcm !== undefined && snap.audioPcm.byteLength > 0) {
      audioChunksRef.current = [snap.audioPcm.slice(0)];
    } else {
      audioChunksRef.current = [];
    }
    if (wsClient.isConnected) {
      wsClient.sendJSON({
        type: 'load_transcript',
        transcriptChunks: liveChunks(snap.transcriptChunks),
      });
      wsClient.sendJSON({ type: 'set_prompt', prompt: snap.prompt });
      wsClient.sendJSON({ type: 'set_speaker_aliases', aliases: snap.speakerAliases });
      wsClient.sendJSON({ type: 'set_speaker_merges', merges: snap.speakerMerges });
      wsClient.sendJSON({ type: 'set_notes', notes: snap.notes });
      wsClient.sendJSON({ type: 'set_analysis_paused', paused: snap.analysisPaused });
    }
    setRestoreOffer(null);
    setError(null);
  }, []);

  useEffect(() => {
    analysisBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [analysisResults]);

  // Silence-detection ticker — forces an analysis run after PAUSE_THRESHOLD_SECS
  // of silence, so the assistant catches up at natural breaks in the conversation.
  const PAUSE_THRESHOLD_SECS = 3;
  useEffect(() => {
    if (appState === 'listening') {
      lastSpeechAtRef.current = 0;
      pauseForcedRef.current = false;
      pauseCheckIntervalRef.current = window.setInterval(() => {
        if (lastSpeechAtRef.current === 0) return;
        const secs = Math.floor((Date.now() - lastSpeechAtRef.current) / 1000);
        if (secs >= PAUSE_THRESHOLD_SECS) {
          setLivePauseSecs(secs);
          if (!pauseForcedRef.current) {
            pauseForcedRef.current = true;
            wsClient.sendJSON({ type: 'force_analysis', source: 'silence' });
          }
        } else {
          setLivePauseSecs(null);
        }
      }, 1000);
    } else {
      if (pauseCheckIntervalRef.current !== null) {
        window.clearInterval(pauseCheckIntervalRef.current);
        pauseCheckIntervalRef.current = null;
      }
      setLivePauseSecs(null);
    }
    return () => {
      if (pauseCheckIntervalRef.current !== null) {
        window.clearInterval(pauseCheckIntervalRef.current);
        pauseCheckIntervalRef.current = null;
      }
    };
  }, [appState]);

  useEffect(() => {
    const id = window.setInterval(() => {
      setNow(Date.now());
      if (appStateRef.current === 'listening') {
        const track = audioCaptureRef.current;
        const quiet = Date.now() - lastSignalAtRef.current >= 10_000;
        const dead = track ? !track.isTrackLive() : false;
        setNoSignal((prev) => (prev === (quiet || dead) ? prev : quiet || dead));
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const analysisIntervalRef = useRef<number>(analysisIntervalMs);
  useEffect(() => {
    analysisIntervalRef.current = analysisIntervalMs;
  }, [analysisIntervalMs]);
  const transcriptChunksRef = useRef<TranscriptChunk[]>(transcriptChunks);
  useEffect(() => {
    transcriptChunksRef.current = transcriptChunks;
  }, [transcriptChunks]);

  const appStateRef = useRef<AppState>(appState);
  useEffect(() => {
    appStateRef.current = appState;
  }, [appState]);
  const sessionIdRef = useRef<string | null>(sessionId);
  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);
  const knownSpeakersRef = useRef<string[]>([]);

  const showCorrectionMessage = useCallback((message: string) => {
    setCorrectionMessage(message);
    if (correctionTimerRef.current !== null) window.clearTimeout(correctionTimerRef.current);
    correctionTimerRef.current = window.setTimeout(() => setCorrectionMessage(null), 7000);
  }, []);

  const handleServerMessage = useCallback((msg: ServerMessage) => {
    switch (msg.type) {
      case 'session_started':
        if (startTimeoutRef.current !== null) {
          window.clearTimeout(startTimeoutRef.current);
          startTimeoutRef.current = null;
        }
        setSessionId(msg.sessionId);
        setMockMode(msg.mockMode);
        setAppState('listening');
        setError(null);
        setDiar({
          ...INITIAL_DIAR,
          status:
            msg.mockMode.diarization || !diarizationEnabledRef.current ? 'disconnected' : 'idle',
        });
        setAiInfo(INITIAL_AI);
        setNoSignal(false);
        lastSignalAtRef.current = Date.now();
        // Re-sync persisted aliases / merges / notes / pause-state to the
        // fresh server session so the server matches the user's preferences.
        if (wsClient.isConnected) {
          wsClient.sendJSON({
            type: 'set_speaker_aliases',
            aliases: speakerAliasesRef.current,
          });
          wsClient.sendJSON({
            type: 'set_speaker_merges',
            merges: speakerMergesRef.current,
          });
          wsClient.sendJSON({ type: 'set_notes', notes: notesRef.current });
          wsClient.sendJSON({
            type: 'set_analysis_paused',
            paused: analysisPausedRef.current,
          });
          wsClient.sendJSON({
            type: 'set_diarization_enabled',
            enabled: diarizationEnabledRef.current,
          });
          wsClient.sendJSON({
            type: 'set_analysis_interval',
            intervalMs: analysisIntervalRef.current,
          });
        }
        break;

      case 'transcript':
        if (msg.isFinal) {
          const now = Date.now();
          const gapMs = lastSpeechAtRef.current > 0 ? now - lastSpeechAtRef.current : 0;
          const pauseSecs = Math.floor(gapMs / 1000);
          setTranscriptChunks((prev) => {
            const pauseMarkers: TranscriptChunk[] =
              pauseSecs >= PAUSE_THRESHOLD_SECS
                ? [
                    {
                      id: -lastSpeechAtRef.current, // distinct negative id for pause markers
                      text: `⏸  Pause: ${pauseSecs}s`,
                      isFinal: true,
                      timestamp: lastSpeechAtRef.current,
                      speaker: null,
                    },
                  ]
                : [];
            return [
              ...prev,
              ...pauseMarkers,
              {
                id: msg.id ?? 0,
                text: msg.text,
                isFinal: true,
                timestamp: msg.timestamp,
                speaker: msg.speaker,
              },
            ];
          });
          lastSpeechAtRef.current = now;
          pauseForcedRef.current = false;
          setLivePauseSecs(null);
          setPartialText(null);
        } else {
          setPartialText(msg.text);
        }
        break;

      case 'diarization_update': {
        setNumSpeakers(msg.numSpeakers);
        setTranscriptChunks((prev) => mergeDiarizationUpdates(prev, msg.updates));
        break;
      }

      case 'status':
        if (msg.service === 'deepgram') setDeepgramStatus(msg.status);
        if (msg.service === 'diarization') {
          setDiar((prev) => {
            return {
              status: msg.status,
              detail: msg.detail,
              code: msg.code,
              nextAttemptAt: msg.nextAttemptAt,
              failures: msg.failures,
              lastSuccessAt: msg.lastSuccessAt ?? prev.lastSuccessAt,
              lastError: msg.lastError ?? prev.lastError,
            };
          });
        }
        if (msg.service === 'openai') {
          setAiInfo({
            status: msg.status,
            detail: msg.detail,
            code: msg.code,
            waitingFor: msg.waitingFor,
            at: msg.at,
            nextRunAt: msg.nextRunAt,
            model: msg.model,
            requestedModel: msg.requestedModel,
          });
        }
        break;

      case 'notice':
        setAiNotice(msg.message);
        if (aiNoticeTimerRef.current !== null) window.clearTimeout(aiNoticeTimerRef.current);
        aiNoticeTimerRef.current = window.setTimeout(() => setAiNotice(null), 7000);
        break;

      case 'chunk_corrected':
        setTranscriptChunks((prev) =>
          prev.map((c) =>
            c.id === msg.chunk.id
              ? {
                  ...c,
                  text: msg.chunk.text,
                  speaker: msg.chunk.speaker,
                  speakerLocked: msg.chunk.speakerLocked === true ? true : undefined,
                  edited: msg.chunk.edited === true ? true : undefined,
                  originalText: msg.chunk.originalText,
                  confidence: msg.chunk.confidence,
                  confidenceReason: msg.chunk.confidenceReason ?? null,
                }
              : c
          )
        );
        break;

      case 'chunk_correction_failed':
        showCorrectionMessage(msg.message);
        break;

      case 'analysis':
        setAnalysisResults((prev) => [...prev, { result: msg.result, timestamp: msg.timestamp }]);
        break;

      case 'summary_status':
        if (msg.status === 'started') {
          setIsSummarizing(true);
          setSummaryMessage(
            `Summarizing the entire call in ${msg.sections ?? 1} section${
              msg.sections === 1 ? '' : 's'
            }…`
          );
        } else if (msg.status === 'complete') {
          setIsSummarizing(false);
          setSummaryMessage('Entire-call summary complete.');
        } else {
          setIsSummarizing(false);
          setSummaryMessage(null);
          setError(`Summary failed: ${msg.message ?? 'Unknown error'}`);
        }
        break;

      case 'llm_log':
        setLlmLogEntries((prev) => [...prev, msg.entry]);
        setLogPaneOpen(true);
        break;

      case 'error':
        setError(`${msg.code}: ${msg.message}`);
        if (msg.code === 'TRANSCRIPTION_CONNECT_FAILED' || msg.code === 'MIC_DENIED') {
          if (startTimeoutRef.current !== null) window.clearTimeout(startTimeoutRef.current);
          startTimeoutRef.current = null;
          setAppState('idle');
          audioCaptureRef.current?.stop();
          audioCaptureRef.current = null;
        }
        break;

      case 'session_saved':
        void clearLocalSnapshot();
        setAppState('idle');
        break;
    }
  }, []);

  useEffect(() => {
    const removeState = wsClient.onStateChange((connected) => {
      setWsConnected(connected);
      if (connected) {
        setError((current) =>
          current === WS_LOST_MESSAGE ||
          current === 'Could not connect to backend. Is the server running?' ||
          current?.startsWith('Could not open the live WebSocket')
            ? null
            : current
        );
      } else {
        audioCaptureRef.current?.stop();
        audioCaptureRef.current = null;
        setActiveMicLabel(null);
        setNoSignal(false);
        publishMicLevel({ rms: 0, peak: 0 });
        setAppState('idle');
        setError(WS_LOST_MESSAGE);
      }
    });
    const removeMsg = wsClient.onMessage(handleServerMessage);

    wsClient
      .connect()
      .then(() => {
        setWsConnected(true);
        setError(null);
      })
      .catch(() => {
        window.setTimeout(() => {
          if (!wsClient.isConnected) {
            setError(
              'Could not open the live WebSocket. The HTTP API is reachable; retrying the socket…'
            );
          }
        }, 1500);
      });

    return () => {
      removeState();
      removeMsg();
    };
  }, [handleServerMessage]);

  const handlePromptChange = useCallback((value: string) => {
    setPrompt(value);
    if (promptDebounceRef.current !== null) window.clearTimeout(promptDebounceRef.current);
    promptDebounceRef.current = window.setTimeout(() => {
      if (wsClient.isConnected) {
        wsClient.sendJSON({ type: 'set_prompt', prompt: value });
      }
    }, 500);
  }, []);

  const handleStart = useCallback(async () => {
    if (appState !== 'idle') return;
    setRestoreOffer(null);
    void clearLocalSnapshot();
    setAppState('starting');
    setError(null);
    cancelMicTest();
    setDiar({ ...INITIAL_DIAR, status: 'idle' });
    setAiInfo(INITIAL_AI);
    setNoSignal(false);
    lastSignalAtRef.current = Date.now();
    audioChunksRef.current = [];

    let capture: AudioCapture;
    try {
      capture = await startAudioCapture(sendAudioChunk, buildCaptureOptions(selectedMicDeviceId));
      setSelectedMicDeviceId(capture.deviceId);
      storeMicDeviceId(capture.deviceId);
      setActiveMicLabel(capture.deviceLabel);
      void refreshMicDevices();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(
        msg.includes('Permission denied') || msg.includes('NotAllowedError')
          ? 'Microphone access denied. Please allow microphone access and try again.'
          : `Microphone error: ${msg}`
      );
      setAppState('idle');
      return;
    }

    audioCaptureRef.current = capture;

    if (!wsClient.isConnected) {
      capture.stop();
      audioCaptureRef.current = null;
      setActiveMicLabel(null);
      setAppState('idle');
      setError('WebSocket disconnected while waiting for mic permission. Please try again.');
      return;
    }

    wsClient.sendJSON({ type: 'set_model', model: openAiModel });
    wsClient.sendJSON({ type: 'set_prompt', prompt });
    wsClient.sendJSON({
      type: 'set_diarization_enabled',
      enabled: diarizationEnabledRef.current,
    });
    wsClient.sendJSON({ type: 'set_analysis_interval', intervalMs: analysisIntervalRef.current });
    wsClient.sendJSON({
      type: 'start_session',
      nextChunkId: nextChunkId(transcriptChunksRef.current),
    });

    const id = window.setTimeout(() => {
      setAppState((current) => {
        if (current === 'starting') {
          audioCaptureRef.current?.stop();
          audioCaptureRef.current = null;
          setActiveMicLabel(null);
          setError('Session start timed out. Check that the backend is running.');
          return 'idle';
        }
        return current;
      });
    }, 22_000); // Allow token sync (3s) and two Deepgram handshakes (8s each + 1s retry).
    startTimeoutRef.current = id;
  }, [
    appState,
    buildCaptureOptions,
    cancelMicTest,
    openAiModel,
    prompt,
    refreshMicDevices,
    selectedMicDeviceId,
    sendAudioChunk,
  ]);

  const handleMicChange = useCallback(
    async (deviceId: string) => {
      if (!deviceId) return;

      const previousDeviceId =
        audioCaptureRef.current?.deviceId || selectedMicDeviceId || null;

      setSelectedMicDeviceId(deviceId);
      storeMicDeviceId(deviceId);

      if (appState !== 'listening') return;

      audioCaptureRef.current?.stop();
      audioCaptureRef.current = null;

      try {
        const capture = await startAudioCapture(sendAudioChunk, buildCaptureOptions(deviceId));
        audioCaptureRef.current = capture;
        setSelectedMicDeviceId(capture.deviceId);
        storeMicDeviceId(capture.deviceId);
        setActiveMicLabel(capture.deviceLabel);
        void refreshMicDevices();
        setError(null);
      } catch (err) {
        if (previousDeviceId) {
          try {
            const capture = await startAudioCapture(
              sendAudioChunk,
              buildCaptureOptions(previousDeviceId)
            );
            audioCaptureRef.current = capture;
            setSelectedMicDeviceId(capture.deviceId);
            storeMicDeviceId(capture.deviceId);
            setActiveMicLabel(capture.deviceLabel);
            setError('Could not switch microphone. Reverted to the previous device.');
            return;
          } catch {
            // fall through
          }
        }

        const msg = err instanceof Error ? err.message : String(err);
        setActiveMicLabel(null);
        setError(
          msg.includes('Permission denied') || msg.includes('NotAllowedError')
            ? 'Microphone access lost. Stop the session and try again.'
            : `Microphone switch failed: ${msg}`
        );
      }
    },
    [appState, buildCaptureOptions, refreshMicDevices, selectedMicDeviceId, sendAudioChunk]
  );

  const handleStop = useCallback(() => {
    if (appState !== 'listening') return;
    setAppState('stopping');
    setAnalysisPaused(true);
    audioCaptureRef.current?.stop();
    audioCaptureRef.current = null;
    setActiveMicLabel(null);
    wsClient.sendJSON({ type: 'stop_session' });
    setNoSignal(false);
    publishMicLevel({ rms: 0, peak: 0 });
  }, [appState]);

  const handleExport = useCallback(() => {
    const stamp = sessionId?.slice(0, 8) ?? String(Date.now());

    if (
      transcriptChunks.length > 0 ||
      analysisResults.length > 0 ||
      llmLogEntries.length > 0
    ) {
      const payload = {
        version: 5,
        exportedAt: new Date().toISOString(),
        sessionId,
        prompt,
        analysisModel: openAiModel,
        transcriptChunks,
        analysisResults,
        llmLogEntries,
        speakerAliases,
        speakerMerges,
        notes,
      };
      const jsonBlob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json',
      });
      const jsonUrl = URL.createObjectURL(jsonBlob);
      const jsonLink = document.createElement('a');
      jsonLink.href = jsonUrl;
      jsonLink.download = `call-session-${stamp}.json`;
      jsonLink.click();
      URL.revokeObjectURL(jsonUrl);
    }

    if (audioChunksRef.current.length > 0) {
      const wavBlob = encodeWav(audioChunksRef.current);
      const wavUrl = URL.createObjectURL(wavBlob);
      const wavLink = document.createElement('a');
      wavLink.href = wavUrl;
      wavLink.download = `call-${stamp}.wav`;
      wavLink.click();
      URL.revokeObjectURL(wavUrl);
    }
  }, [
    sessionId,
    prompt,
    openAiModel,
    transcriptChunks,
    analysisResults,
    llmLogEntries,
    speakerAliases,
    speakerMerges,
    notes,
  ]);

  const handleClear = useCallback(() => {
    void clearLocalSnapshot();
    setTranscriptChunks([]);
    setPartialText(null);
    setSpeakerFilter(null);
    setAnalysisResults([]);
    setLlmLogEntries([]);
    setExpandedLogIds(new Set());
    setSessionId(null);
    setError(null);
    setAiInfo(INITIAL_AI);
    setAiNotice(null);
    setIsSummarizing(false);
    setSummaryMessage(null);
    setDeepgramStatus('disconnected');
    setDiar(INITIAL_DIAR);
    setNumSpeakers(0);
    setAnalysisPaused(true);
    setActiveMicLabel(null);
    audioChunksRef.current = [];
    lastSpeechAtRef.current = 0;
    pauseForcedRef.current = false;
  }, []);

  const handleUploadAudio = useCallback(() => {
    audioUploadInputRef.current?.click();
  }, []);

  const handleAudioFileSelected = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploading(true);
    setUploadMessage('Transcribing & Diarizing Audio File (this may take a minute)...');
    setError(null);

    try {
      const res = await fetch(`${API_BASE}/sessions/upload`, {
        method: 'POST',
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
        },
        body: file,
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || `Server returned status ${res.status}`);
      }

      const sessionData = await res.json();

      const snap: LocalSessionSnapshot = {
        schemaVersion: 1,
        updatedAt: Date.now(),
        sessionId: sessionData.sessionId,
        wasListening: false,
        transcriptChunks: sessionData.transcriptChunks || [],
        partialText: null,
        prompt: sessionData.customPrompt || 'Summarize what has been said so far. Note any decisions, action items, or open questions.',
        analysisResults: sessionData.analysisResults || [],
        llmLogEntries: sessionData.llmLogEntries || [],
        speakerAliases: sessionData.speakerAliases || {},
        speakerMerges: sessionData.speakerMerges || {},
        notes: sessionData.notes || '',
        analysisPaused: true,
        mockMode: { deepgram: false, openai: false, diarization: false }
      };

      applyRestore(snap);
      setIsUploading(false);
      setUploadMessage('');
    } catch (err) {
      setIsUploading(false);
      setUploadMessage('');
      const msg = err instanceof Error ? err.message : String(err);
      setError(`Audio upload failed: ${msg}`);
      console.error(err);
    } finally {
      e.target.value = '';
    }
  }, [applyRestore]);

  const handleImport = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileSelected = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const raw = ev.target?.result as string;
        const data = JSON.parse(raw);

        if (
          data.version !== 1 &&
          data.version !== 2 &&
          data.version !== 3 &&
          data.version !== 4 &&
          data.version !== 5
        ) {
          setError(`Import failed: unrecognized version "${data.version}"`);
          return;
        }

        if (data.prompt !== undefined) {
          setPrompt(data.prompt);
          if (wsClient.isConnected) {
            wsClient.sendJSON({ type: 'set_prompt', prompt: data.prompt });
          }
        }
        if (
          typeof data.analysisModel === 'string' &&
          isValidModelId(data.analysisModel)
        ) {
          setOpenAiModel(data.analysisModel);
          try {
            localStorage.setItem(OPENAI_MODEL_KEY, data.analysisModel);
          } catch {
            // ignore
          }
          if (wsClient.isConnected) {
            wsClient.sendJSON({ type: 'set_model', model: data.analysisModel });
          }
        }
        if (Array.isArray(data.transcriptChunks)) {
          // v1 chunks didn't have id or speaker — backfill those.
          const importedChunks = normalizeChunks(data.transcriptChunks);
          setTranscriptChunks(importedChunks);
          setSpeakerFilter(null);
          if (wsClient.isConnected) {
            wsClient.sendJSON({
              type: 'load_transcript',
              transcriptChunks: liveChunks(importedChunks),
            });
          }
        }
        if (Array.isArray(data.analysisResults)) setAnalysisResults(data.analysisResults);
        if (Array.isArray(data.llmLogEntries)) {
          setLlmLogEntries(data.llmLogEntries);
          if (data.llmLogEntries.length > 0) setLogPaneOpen(true);
        }
        if (data.sessionId) setSessionId(data.sessionId);
        if (data.speakerAliases && typeof data.speakerAliases === 'object') {
          const aliases = data.speakerAliases as Record<string, string>;
          setSpeakerAliases(aliases);
          try {
            localStorage.setItem(SPEAKER_ALIASES_KEY, JSON.stringify(aliases));
          } catch {
            // ignore
          }
          if (wsClient.isConnected) {
            wsClient.sendJSON({ type: 'set_speaker_aliases', aliases });
          }
        }
        if (data.speakerMerges && typeof data.speakerMerges === 'object') {
          const merges = data.speakerMerges as Record<string, string>;
          setSpeakerMerges(merges);
          try {
            localStorage.setItem(SPEAKER_MERGES_KEY, JSON.stringify(merges));
          } catch {
            // ignore
          }
          if (wsClient.isConnected) {
            wsClient.sendJSON({ type: 'set_speaker_merges', merges });
          }
        }
        if (typeof data.notes === 'string') {
          setNotes(data.notes);
          try {
            localStorage.setItem(NOTES_KEY, data.notes);
          } catch {
            // ignore
          }
          if (wsClient.isConnected) {
            wsClient.sendJSON({ type: 'set_notes', notes: data.notes });
          }
        }
        setError(null);
      } catch {
        setError('Import failed: file is not valid JSON');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }, []);

  const handleSavePrompt = useCallback(() => {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    setSavedPrompts((prev) => {
      if (prev.includes(trimmed)) return prev;
      const next = [trimmed, ...prev];
      localStorage.setItem('copilot_saved_prompts', JSON.stringify(next));
      return next;
    });
  }, [prompt]);

  const handleDeletePrompt = useCallback((idx: number) => {
    setSavedPrompts((prev) => {
      const next = prev.filter((_, i) => i !== idx);
      localStorage.setItem('copilot_saved_prompts', JSON.stringify(next));
      return next;
    });
  }, []);

  const handleSelectSavedPrompt = useCallback((p: string) => {
    setPrompt(p);
    if (wsClient.isConnected) {
      wsClient.sendJSON({ type: 'set_prompt', prompt: p });
    }
  }, []);

  // Aliases are keyed by the CANONICAL speaker label (the post-merge identity).
  // Callers from the transcript chips and the speakers panel pass canonical
  // labels directly. Pass an empty string to remove an alias.
  const handleRenameSpeaker = useCallback((canonLabel: string, newName: string) => {
    setSpeakerAliases((prev) => {
      const next = { ...prev };
      const trimmed = newName.trim();
      if (trimmed.length === 0) {
        delete next[canonLabel];
      } else {
        next[canonLabel] = trimmed;
      }
      try {
        localStorage.setItem(SPEAKER_ALIASES_KEY, JSON.stringify(next));
      } catch {
        // ignore quota / private-mode failures
      }
      if (wsClient.isConnected) {
        wsClient.sendJSON({ type: 'set_speaker_aliases', aliases: next });
      }
      return next;
    });
  }, []);

  const persistMerges = useCallback((next: Record<string, string>) => {
    try {
      localStorage.setItem(SPEAKER_MERGES_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
    if (wsClient.isConnected) {
      wsClient.sendJSON({ type: 'set_speaker_merges', merges: next });
    }
  }, []);

  const handleMergeSpeaker = useCallback(
    (source: string, target: string) => {
      setSpeakerMerges((prev) => {
        const next = applyMerge(prev, source, target);
        if (next === prev) return prev;
        persistMerges(next);
        return next;
      });
      // If the source had its own alias, drop it — the merged identity uses
      // the target's alias going forward. (We don't auto-copy the source's
      // alias onto the target so we don't accidentally overwrite an intentional
      // name the user already set.)
      setSpeakerAliases((prev) => {
        if (!(source in prev)) return prev;
        const next = { ...prev };
        delete next[source];
        try {
          localStorage.setItem(SPEAKER_ALIASES_KEY, JSON.stringify(next));
        } catch {
          // ignore
        }
        if (wsClient.isConnected) {
          wsClient.sendJSON({ type: 'set_speaker_aliases', aliases: next });
        }
        return next;
      });
    },
    [persistMerges]
  );

  const handleUnmergeSpeaker = useCallback(
    (source: string) => {
      setSpeakerMerges((prev) => {
        const next = applyUnmerge(prev, source);
        if (next === prev) return prev;
        persistMerges(next);
        return next;
      });
    },
    [persistMerges]
  );

  const handleNotesChange = useCallback((value: string) => {
    setNotes(value);
    try {
      localStorage.setItem(NOTES_KEY, value);
    } catch {
      // ignore quota / private-mode failures
    }
    if (notesDebounceRef.current !== null) {
      window.clearTimeout(notesDebounceRef.current);
    }
    notesDebounceRef.current = window.setTimeout(() => {
      if (wsClient.isConnected) {
        wsClient.sendJSON({ type: 'set_notes', notes: value });
      }
    }, 500);
  }, []);

  const handleRunNow = useCallback(() => {
    if (wsClient.isConnected) {
      if (appState !== 'listening') {
        wsClient.sendJSON({ type: 'load_transcript', transcriptChunks: liveChunks(transcriptChunks) });
        wsClient.sendJSON({ type: 'set_prompt', prompt });
      }
      wsClient.sendJSON({ type: 'set_model', model: openAiModel });
      wsClient.sendJSON({ type: 'force_analysis', source: 'user' });
    }
  }, [appState, openAiModel, prompt, transcriptChunks]);

  const loadModelCatalog = useCallback(async (refresh: boolean) => {
    setModelCatalogLoading(true);
    const result = await fetchModelCatalog(API_BASE, refresh);
    setModelCatalog((prev) => result ?? prev);
    setModelCatalogLoading(false);
  }, []);

  useEffect(() => {
    void loadModelCatalog(false);
  }, [loadModelCatalog]);

  const handleModelChange = useCallback((model: string) => {
    setOpenAiModel(model);
    try {
      localStorage.setItem(OPENAI_MODEL_KEY, model);
    } catch {
      // ignore
    }
    if (wsClient.isConnected) {
      wsClient.sendJSON({ type: 'set_model', model });
    }
  }, []);

  const handleIntervalChange = useCallback((intervalMs: number) => {
    setAnalysisIntervalMs(intervalMs);
    try {
      localStorage.setItem(ANALYSIS_INTERVAL_KEY, String(intervalMs));
    } catch {
      // ignore
    }
    if (wsClient.isConnected) {
      wsClient.sendJSON({ type: 'set_analysis_interval', intervalMs });
    }
  }, []);

  const submitCorrection = useCallback(
    (id: number, patch: CorrectionPatch, options?: { newSpeaker?: boolean }) => {
      const current = transcriptChunksRef.current.find((c) => c.id === id);
      if (!current) return;
      const live = appStateRef.current === 'listening' || appStateRef.current === 'stopping';

      if (live && wsClient.isConnected) {
        if (options?.newSpeaker) {
          wsClient.sendJSON({ type: 'correct_chunk', id, newSpeaker: true });
          return;
        }
        const updated = applyChunkCorrection(current, patch);
        if (!updated) {
          showCorrectionMessage('Transcript text cannot be empty.');
          return;
        }
        setTranscriptChunks((prev) => prev.map((c) => (c.id === id ? updated : c)));
        wsClient.sendJSON({ type: 'correct_chunk', id, ...patch });
        return;
      }

      const effective: CorrectionPatch = options?.newSpeaker
        ? { speaker: patch.speaker }
        : patch;
      const updated = applyChunkCorrection(current, effective);
      if (!updated) {
        showCorrectionMessage('Transcript text cannot be empty.');
        return;
      }
      setTranscriptChunks((prev) => prev.map((c) => (c.id === id ? updated : c)));

      const savedSessionId = sessionIdRef.current;
      if (savedSessionId) {
        void fetch(
          `${API_BASE}/sessions/${encodeURIComponent(savedSessionId)}/chunks/${id}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...effective, previousText: current.text }),
          }
        )
          .then((res) => {
            if (res.status === 409) {
              showCorrectionMessage('The saved copy of this line did not match, so only this view changed.');
            }
          })
          .catch(() => {
            showCorrectionMessage('Could not reach the server, so the saved copy was not updated.');
          });
      }
    },
    [showCorrectionMessage]
  );

  const handleEditChunk = useCallback(
    (id: number, text: string) => submitCorrection(id, { text }),
    [submitCorrection]
  );
  const handleRestoreChunk = useCallback(
    (id: number) => submitCorrection(id, { restore: true }),
    [submitCorrection]
  );
  const handleChangeChunkSpeaker = useCallback(
    (id: number, speaker: string | null) => {
      const isNew = speaker !== null && !knownSpeakersRef.current.includes(speaker);
      submitCorrection(id, { speaker }, isNew ? { newSpeaker: true } : undefined);
    },
    [submitCorrection]
  );
  const handleAutoChunkSpeaker = useCallback(
    (id: number) => submitCorrection(id, { autoSpeaker: true }),
    [submitCorrection]
  );

  const handleSummarizeEntireCall = useCallback(() => {
    if (!wsClient.isConnected || transcriptChunks.length === 0 || isSummarizing) return;
    setError(null);
    setSummaryMessage('Preparing entire-call summary…');
    if (appState !== 'listening') {
      wsClient.sendJSON({ type: 'load_transcript', transcriptChunks: liveChunks(transcriptChunks) });
    }
    wsClient.sendJSON({ type: 'set_model', model: openAiModel });
    wsClient.sendJSON({ type: 'summarize_call' });
  }, [appState, isSummarizing, openAiModel, transcriptChunks]);

  const handleToggleAnalysisPause = useCallback(() => {
    if (appState !== 'listening') return;
    setAnalysisPaused((p) => {
      const next = !p;
      wsClient.sendJSON({ type: 'set_analysis_paused', paused: next });
      return next;
    });
  }, [appState]);

  const handleToggleDiarization = useCallback(() => {
    setDiarizationEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(DIARIZATION_ENABLED_KEY, String(next));
      } catch {
        // ignore
      }
      if (wsClient.isConnected) {
        wsClient.sendJSON({ type: 'set_diarization_enabled', enabled: next });
      }
      if (!next) {
        setDiarStatus('disconnected');
      } else if (appState === 'listening') {
        setDiarStatus('idle');
      }
      return next;
    });
  }, [appState]);

  const toggleLogEntry = useCallback((idx: number) => {
    setExpandedLogIds((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  }, []);

  const isListening = appState === 'listening';
  const isBusy =
    appState === 'starting' || appState === 'stopping' || isUploading || isSummarizing;
  const hasAudio = audioChunksRef.current.length > 0;
  const hasData =
    transcriptChunks.length > 0 || analysisResults.length > 0 || llmLogEntries.length > 0;

  // Unique raw speaker labels seen in the current transcript, in first-
  // appearance order. Feeds the SpeakersPanel directly.
  const knownRawSpeakers = useMemo(() => {
    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const c of transcriptChunks) {
      if (c.speaker && !seen.has(c.speaker)) {
        seen.add(c.speaker);
        ordered.push(c.speaker);
      }
    }
    return ordered;
  }, [transcriptChunks]);
  knownSpeakersRef.current = knownRawSpeakers;

  const visibleTranscriptChunks = useMemo(() => {
    if (!speakerFilter) return transcriptChunks;
    return transcriptChunks.filter(
      (chunk) =>
        chunk.speaker !== null &&
        canonicalLabel(chunk.speaker, speakerMerges) === speakerFilter
    );
  }, [speakerFilter, speakerMerges, transcriptChunks]);

  const diarServerAvailable =
    !mockMode.diarization && serviceHealth.diarization !== 'disabled';

  const sessionActive = isListening || appState === 'starting' || appState === 'stopping';

  const diarStatusView = diarView(
    {
      enabled: diarizationEnabled,
      sessionActive,
      notConfiguredInSession: mockMode.diarization,
      status: diar.status,
      detail: diar.detail,
      code: diar.code,
      nextAttemptAt: diar.nextAttemptAt,
      failures: diar.failures,
      lastSuccessAt: diar.lastSuccessAt,
      lastError: diar.lastError,
      health: serviceHealth.diarization,
      healthDetail: serviceHealth.diarDetail,
      healthBusy: serviceHealth.diarBusy,
    },
    now
  );
  const diarBadgeStatus = diarStatusView.badge;

  const asrBadgeStatus =
    isListening || appState === 'starting' || appState === 'stopping'
      ? mockMode.deepgram
        ? 'mock'
        : deepgramStatus === 'connected'
        ? 'connected'
        : deepgramStatus === 'connecting'
        ? 'connecting'
        : deepgramStatus === 'error'
        ? 'error'
        : 'disconnected'
      : readinessToBadge(serviceHealth.asr);

  const aiStatusView = aiView(
    {
      sessionActive,
      mock: mockMode.openai,
      paused: isListening && analysisPaused,
      status: aiInfo.status,
      detail: aiInfo.detail,
      code: aiInfo.code,
      waitingFor: aiInfo.waitingFor,
      at: aiInfo.at,
      nextRunAt: aiInfo.nextRunAt,
      model: aiInfo.model,
      requestedModel: aiInfo.requestedModel,
      health: serviceHealth.openai,
    },
    now
  );
  const aiBadgeStatus = aiStatusView.badge;

  const modelOptions = buildOptions(modelCatalog, openAiModel);
  const costSummary = sessionCost(llmLogEntries, sessionId);
  const projection = projectHourly({
    entries: llmLogEntries,
    sessionId,
    model: openAiModel,
    intervalMs: analysisIntervalMs,
    paused: analysisPaused || !isListening,
    estimatedInputChars: Math.min(
      12000,
      transcriptChunks.reduce((n, c) => n + c.text.length, 0)
    ),
  });
  const costPrice = priceFor(openAiModel);
  const costText = (() => {
    const spent = costSummary.calls
      ? `Session: ${formatUsd(costSummary.usd)} over ${costSummary.calls} call${
          costSummary.calls === 1 ? '' : 's'
        }${costSummary.unpricedCalls ? ` (${costSummary.unpricedCalls} unpriced)` : ''}`
      : 'Session: $0 so far';
    let rate: string;
    if (!costPrice) rate = 'price unavailable for this model';
    else if (projection.kind === 'paused') rate = isListening ? '$0/hour while paused' : 'no calls while idle';
    else if (projection.kind === 'unavailable') rate = projection.reason;
    else
      rate = `about ${formatUsd(projection.usd)}/hour at ${Math.round(projection.callsPerHour)} calls/hour (${
        projection.basis
      })`;
    return `${spent} · ${rate} · prices as of ${PRICES_AS_OF}`;
  })();

  const micBadgeStatus =
    isListening
      ? 'connected'
      : appState === 'starting'
      ? 'connecting'
      : micDevices.length > 0
      ? 'ready'
      : 'disconnected';

  return (
    <div className="h-screen flex flex-col overflow-hidden bg-gray-950">
      <header className="bg-gray-900 border-b border-gray-700 px-5 py-3 flex flex-col gap-2">
        <div className="flex items-center gap-4 flex-wrap">
          <div className="flex items-center gap-2 mr-2">
            <span className="text-lg font-bold text-white tracking-tight">Call Copilot</span>
            <span className="text-xs text-gray-500 font-mono bg-gray-800 px-1.5 py-0.5 rounded">
              v1
            </span>
            {appState === 'idle' && <a className="text-sm text-teal-300 hover:underline" href="/coach">Coach Mode ↗</a>}
          </div>

          <div className="flex items-center gap-2">
            <StatusBadge label="WS" status={wsConnected ? 'connected' : 'disconnected'} />
            <MicStatusBadge
              status={micBadgeStatus}
              listening={isListening}
              noSignal={noSignal}
              test={micTest.state}
              onTest={() => {
                void micTest.start();
              }}
              onCancelTest={micTest.cancel}
              onDismissTest={micTest.dismiss}
              devices={micDevices}
              selectedDeviceId={selectedMicDeviceId}
              activeDeviceLabel={activeMicLabel}
              onDeviceChange={handleMicChange}
              onDropdownFocus={() => {
                void ensureMicLabels();
              }}
              disabled={appState === 'starting' || appState === 'stopping'}
            />
            <StatusBadge label="ASR" status={asrBadgeStatus} />
            <StatusBadge
              label="Diar"
              status={diarBadgeStatus}
              details={
                <StatusDetails view={diarStatusView}>
                  <button
                    type="button"
                    onClick={handleToggleDiarization}
                    className="mt-1 px-2 py-1 rounded text-xs bg-gray-700 hover:bg-gray-600 text-gray-200"
                    title={
                      !diarServerAvailable
                        ? 'The sidecar still needs a Hugging Face key and DIARIZATION_URL in server/.env'
                        : undefined
                    }
                  >
                    {diarizationEnabled ? 'Turn speaker labels off' : 'Turn speaker labels on'}
                  </button>
                </StatusDetails>
              }
            />
            <StatusBadge
              label="AI"
              status={aiBadgeStatus}
              details={<StatusDetails view={aiStatusView} />}
            />
          </div>

          <Resources />
          <button
            type="button"
            onClick={() => {
              setKeysError(null);
              setKeysOpen(true);
              void getKeyStatus().then(setKeysStatus);
            }}
            className="px-2.5 py-1 rounded text-xs font-medium bg-gray-800 hover:bg-gray-700 text-gray-300 transition-colors"
            title="Enter or update API keys"
          >
            Keys{keysStatus && <span className="ml-1.5 text-emerald-300">
              {Object.values(keysStatus).filter((key) => key.configured).length} configured
            </span>}
          </button>
          {keysOpen && (
            <KeysDialog
              status={keysStatus}
              saving={keysSaving}
              error={keysError}
              onSave={(values) => void handleSaveKeys(values)}
              onContinueWithout={handleContinueWithoutKeys}
            />
          )}

          {numSpeakers > 0 && (
            <span className="text-xs text-gray-400 bg-gray-800 px-2 py-0.5 rounded">
              {numSpeakers} speaker{numSpeakers === 1 ? '' : 's'} detected
            </span>
          )}

          {sessionId && (
            <span className="text-xs text-gray-600 font-mono hidden lg:block">
              session: {sessionId.slice(0, 8)}…
            </span>
          )}

          <div className="flex-1" />

          <div className="flex items-center gap-2">
            <button
              onClick={handleStart}
              disabled={isListening || isBusy || !wsConnected}
              title={
                !wsConnected
                  ? 'Start needs a live WebSocket to the backend (WS badge). Refresh after the server is running.'
                  : undefined
              }
              className="px-4 py-1.5 rounded text-sm font-semibold bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              {appState === 'starting' ? 'Starting…' : '▶ Start'}
            </button>
            <button
              onClick={handleStop}
              disabled={!isListening || isBusy}
              className="px-4 py-1.5 rounded text-sm font-semibold bg-red-700 hover:bg-red-600 text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              {appState === 'stopping' ? 'Stopping…' : '■ Stop'}
            </button>
            {isListening && (
              <button
                onClick={handleToggleAnalysisPause}
                disabled={isBusy}
                type="button"
                title="Pause or resume OpenAI analysis; transcription continues. Run Now still works while paused."
                className={`px-3 py-1.5 rounded text-sm font-semibold transition-colors
                  disabled:opacity-40 disabled:cursor-not-allowed
                  ${
                    analysisPaused
                      ? 'bg-amber-600 hover:bg-amber-500 text-white'
                      : 'bg-gray-700 hover:bg-gray-600 text-gray-200'
                  }`}
              >
                {analysisPaused ? '▶ Resume analysis' : '⏸ Pause analysis'}
              </button>
            )}
            <button
              onClick={handleExport}
              disabled={!hasData && !hasAudio}
              className="px-3 py-1.5 rounded text-sm font-medium bg-gray-700 hover:bg-gray-600 text-gray-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              title="Export session JSON and WAV audio"
            >
              ↓ Export
            </button>
            <button
              onClick={handleUploadAudio}
              disabled={isListening || isBusy}
              className="px-3 py-1.5 rounded text-sm font-medium bg-emerald-700 hover:bg-emerald-600 text-emerald-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              title="Upload WAV or MP3 audio file to transcribe & diarize"
            >
              ↑ Upload Audio
            </button>
            <button
              onClick={handleImport}
              disabled={isListening || isBusy}
              className="px-3 py-1.5 rounded text-sm font-medium bg-gray-700 hover:bg-gray-600 text-gray-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              title="Import a previously exported session"
            >
              ↑ Import
            </button>
            <button
              onClick={() => setLogPaneOpen((o) => !o)}
              className={`px-3 py-1.5 rounded text-sm font-medium transition-colors ${
                logPaneOpen
                  ? 'bg-indigo-700 text-indigo-100 hover:bg-indigo-600'
                  : 'bg-gray-800 hover:bg-gray-700 text-gray-400'
              }`}
              title="Toggle LLM call log"
            >
              LLM Log{llmLogEntries.length > 0 ? ` (${llmLogEntries.length})` : ''}
            </button>
            <button
              onClick={handleClear}
              disabled={isListening || isBusy}
              className="px-3 py-1.5 rounded text-sm font-medium bg-gray-800 hover:bg-gray-700 text-gray-400 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              Clear
            </button>
          </div>
        </div>

        {error && (
          <div className="px-3 py-1.5 bg-red-950 border border-red-800 rounded text-xs text-red-300">
            ⚠ {error}
          </div>
        )}
        {restoreOffer && (
          <div className="px-3 py-2 bg-amber-950 border border-amber-800 rounded text-xs text-amber-200 flex flex-wrap items-center gap-3">
            <span>
              Recover autosaved transcript and local recording snapshot from{' '}
              <span className="font-mono text-amber-100">
                {new Date(restoreOffer.updatedAt).toLocaleString()}
              </span>
              ?
            </span>
            {restoreOffer.sessionId && (
              <a
                href={`${API_BASE}/sessions/${encodeURIComponent(restoreOffer.sessionId)}/autosave/wav`}
                download
                className="text-amber-400 hover:text-amber-300 underline shrink-0"
              >
                Download server WAV
              </a>
            )}
            <div className="flex items-center gap-2 ml-auto">
              <button
                type="button"
                onClick={() => applyRestore(restoreOffer)}
                className="px-3 py-1 rounded font-semibold bg-amber-600 hover:bg-amber-500 text-white transition-colors"
              >
                Restore
              </button>
              <button
                type="button"
                onClick={() => {
                  void clearLocalSnapshot();
                  setRestoreOffer(null);
                }}
                className="px-3 py-1 rounded font-medium bg-gray-800 hover:bg-gray-700 text-gray-300 transition-colors"
              >
                Discard
              </button>
            </div>
          </div>
        )}
        {(mockMode.deepgram || mockMode.openai || mockMode.diarization) && (
          <div className="px-3 py-1 bg-purple-950 border border-purple-800 rounded text-xs text-purple-300">
            Mock / disabled —{' '}
            {[
              mockMode.deepgram && 'Deepgram using sample transcript',
              mockMode.openai && 'OpenAI using mock responses',
              mockMode.diarization && 'Diarization disabled',
            ]
              .filter(Boolean)
              .join(' · ')}{' '}
            (use Keys to enable real services)
          </div>
        )}
      </header>

      {/* Prompt bar */}
      <div className="bg-gray-900 border-b border-gray-700 px-5 py-3 space-y-2">
        <div className="flex items-center gap-3 flex-wrap">
          <label className="text-xs text-gray-400 font-medium">
            Copilot Prompt
            <span className="ml-2 text-gray-600 font-normal">
              — {sessionActive ? aiStatusView.lines[0] : 'runs automatically while listening'} · or use Run Now
            </span>
            {aiNotice && <span className="ml-2 text-amber-300 font-normal">{aiNotice}</span>}
          </label>
          <div className="flex items-center gap-2 ml-auto">
            <select
              value={analysisIntervalMs}
              onChange={(event) => handleIntervalChange(Number(event.target.value))}
              className="bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-gray-300 focus:outline-none focus:border-emerald-600"
              title="Minimum time between automatic analyses (including the silence trigger)"
            >
              {ANALYSIS_INTERVALS.map((option) => (
                <option key={option.ms} value={option.ms}>
                  {option.label}
                </option>
              ))}
            </select>
            <select
              value={customModelOpen ? '__custom__' : openAiModel}
              onChange={(event) => {
                if (event.target.value === '__custom__') {
                  setCustomModelText('');
                  setCustomModelOpen(true);
                } else {
                  setCustomModelOpen(false);
                  handleModelChange(event.target.value);
                }
              }}
              disabled={isSummarizing}
              className="bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-gray-300 focus:outline-none focus:border-emerald-600 disabled:opacity-40 max-w-[260px]"
              title={`Model used for live analysis and entire-call summaries. ${catalogSummary(
                modelCatalog,
                modelCatalogLoading
              )}`}
            >
              {(['openai', 'anthropic', 'xai'] as const).map((provider) => {
                const group = modelOptions.filter((m) => m.provider === provider);
                if (group.length === 0) return null;
                return (
                  <optgroup key={provider} label={PROVIDER_LABELS[provider]}>
                    {group.map((model) => (
                      <option key={model.id} value={model.id}>
                        {optionLabel(model)}
                      </option>
                    ))}
                  </optgroup>
                );
              })}
              <option value="__custom__">Other model ID…</option>
            </select>
            <button
              type="button"
              onClick={() => void loadModelCatalog(true)}
              disabled={modelCatalogLoading}
              className="px-1.5 py-1 rounded text-xs bg-gray-800 hover:bg-gray-700 text-gray-300 disabled:opacity-40"
              title={`Refresh model lists from your configured providers. ${catalogSummary(
                modelCatalog,
                modelCatalogLoading
              )}`}
            >
              ↻
            </button>
            {customModelOpen && (
              <form
                className="flex items-center gap-1"
                onSubmit={(event) => {
                  event.preventDefault();
                  const id = customModelText.trim();
                  if (!isValidModelId(id)) return;
                  handleModelChange(id);
                  setCustomModelOpen(false);
                }}
              >
                <input
                  value={customModelText}
                  onChange={(event) => setCustomModelText(event.target.value)}
                  placeholder="exact API model ID"
                  autoFocus
                  className="bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-gray-200 w-44 focus:outline-none focus:border-emerald-600"
                />
                <button
                  type="submit"
                  disabled={!isValidModelId(customModelText.trim())}
                  className="px-2 py-1 rounded text-xs bg-emerald-700 hover:bg-emerald-600 text-white disabled:opacity-40"
                >
                  Use
                </button>
                <button
                  type="button"
                  onClick={() => setCustomModelOpen(false)}
                  className="px-2 py-1 rounded text-xs bg-gray-800 text-gray-300"
                >
                  Cancel
                </button>
              </form>
            )}
            {savedPrompts.length > 0 && (
              <select
                value=""
                onChange={(e) => {
                  if (e.target.value) handleSelectSavedPrompt(e.target.value);
                }}
                className="bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-gray-300 focus:outline-none focus:border-emerald-600 max-w-[220px] truncate"
              >
                <option value="">— saved prompts —</option>
                {savedPrompts.map((p, i) => (
                  <option key={i} value={p}>
                    {p.length > 60 ? p.slice(0, 58) + '…' : p}
                  </option>
                ))}
              </select>
            )}
            <button
              onClick={handleSavePrompt}
              disabled={!prompt.trim() || savedPrompts.includes(prompt.trim())}
              className="px-2.5 py-1 rounded text-xs font-medium bg-gray-700 hover:bg-gray-600 text-gray-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              title="Save current prompt to the list"
            >
              Save
            </button>
            <button
              onClick={handleRunNow}
              disabled={!wsConnected || !prompt.trim() || isSummarizing}
              className="px-2.5 py-1 rounded text-xs font-semibold bg-emerald-700 hover:bg-emerald-600 text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              title="Run this prompt against the current transcript immediately"
            >
              ▶ Run Now
            </button>
            <button
              onClick={handleSummarizeEntireCall}
              disabled={!wsConnected || transcriptChunks.length === 0 || isSummarizing}
              className="px-2.5 py-1 rounded text-xs font-semibold bg-indigo-700 hover:bg-indigo-600 text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              title="Create a structured summary using the complete transcript"
            >
              {isSummarizing ? 'Summarizing…' : 'Summarize Entire Call'}
            </button>
          </div>
        </div>
        <textarea
          value={prompt}
          onChange={(e) => handlePromptChange(e.target.value)}
          placeholder="e.g. What did the other person ask for? List any commitments I made."
          rows={2}
          className="w-full bg-gray-800 border border-gray-700 rounded px-3 py-2 text-sm text-gray-200 placeholder-gray-600 resize-none focus:outline-none focus:border-emerald-600 transition-colors"
        />
        <div className="text-xs text-gray-500">{costText}</div>
        {summaryMessage && (
          <div className="text-xs text-indigo-300">{summaryMessage}</div>
        )}
        {savedPrompts.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {savedPrompts.map((p, i) => (
              <div
                key={i}
                className="flex items-center gap-1 bg-gray-800 border border-gray-700 rounded px-2 py-0.5 text-xs text-gray-400 group"
              >
                <button
                  onClick={() => handleSelectSavedPrompt(p)}
                  className="hover:text-emerald-400 transition-colors text-left truncate max-w-[260px]"
                  title={p}
                >
                  {p.length > 45 ? p.slice(0, 43) + '…' : p}
                </button>
                <button
                  onClick={() => handleDeletePrompt(i)}
                  className="text-gray-600 hover:text-red-400 transition-colors ml-1 shrink-0"
                  title="Delete saved prompt"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Main panels */}
      <div
        className={`overflow-hidden p-3 min-h-0 ${
          logPaneOpen ? 'flex-none h-[55vh]' : 'flex-1'
        }`}
      >
        <PanelGroup direction="horizontal" autoSaveId="copilot-columns" className="h-full">
          <Panel defaultSize={30} minSize={18} maxSize={55} className="min-h-0">
            <PanelGroup direction="vertical" autoSaveId="copilot-left-column" className="h-full">
              <Panel defaultSize={60} minSize={15} className="min-h-0">
                <SpeakersPanel
                  knownRawSpeakers={knownRawSpeakers}
                  aliases={speakerAliases}
                  merges={speakerMerges}
                  onRename={handleRenameSpeaker}
                  onMerge={handleMergeSpeaker}
                  onUnmerge={handleUnmergeSpeaker}
                  selectedSpeaker={speakerFilter}
                  onSelectSpeaker={setSpeakerFilter}
                  micDeviceId={selectedMicDeviceId}
                />
              </Panel>
              <ResizeHandle axis="y" />
              <Panel defaultSize={40} minSize={15} className="min-h-0">
                <NotesPanel notes={notes} onChange={handleNotesChange} />
              </Panel>
            </PanelGroup>
          </Panel>

          <ResizeHandle axis="x" />

          <Panel defaultSize={70} minSize={45} className="min-h-0">
            <PanelGroup direction="vertical" autoSaveId="copilot-right-column" className="h-full">
              <Panel defaultSize={60} minSize={20} className="min-h-0">
                <div className="h-full flex flex-col panel">
                  <div className="panel-header">
                    <span className="panel-title">AI Analysis</span>
                    <span className="text-xs text-gray-500">
                      {analysisResults.length} result{analysisResults.length !== 1 ? 's' : ''}
                    </span>
                  </div>
                  <div className="panel-body flex-1 overflow-y-auto space-y-4 text-sm">
                    {analysisResults.length === 0 && (
                      <p className="text-gray-600 italic text-center mt-8">
                        {prompt.trim()
                          ? 'Analysis results will appear here once listening begins…'
                          : 'Enter a prompt above, then start listening to see AI analysis…'}
                      </p>
                    )}
                    {analysisResults.map((entry, i) => (
                      <div key={i} className="border border-gray-800 rounded-lg p-3 bg-gray-900/50">
                        <div className="text-xs text-gray-600 font-mono mb-2">
                          {new Date(entry.timestamp).toLocaleTimeString('en-US', {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                            hour12: false,
                          })}
                          <span className="ml-2 text-gray-700">#{i + 1}</span>
                        </div>
                        <p className="text-gray-200 leading-relaxed whitespace-pre-wrap">
                          {entry.result}
                        </p>
                      </div>
                    ))}
                    <div ref={analysisBottomRef} />
                  </div>
                </div>
              </Panel>
              <ResizeHandle axis="y" />
              <Panel defaultSize={40} minSize={15} className="min-h-0">
                <TranscriptPanel
                  chunks={visibleTranscriptChunks}
                  partialText={speakerFilter ? null : partialText}
                  livePauseSecs={speakerFilter ? null : livePauseSecs}
                  aliases={speakerAliases}
                  merges={speakerMerges}
                  knownRawSpeakers={knownRawSpeakers}
                  onRenameSpeaker={handleRenameSpeaker}
                  onMergeSpeaker={handleMergeSpeaker}
                  speakerFilter={speakerFilter}
                  onClearSpeakerFilter={() => setSpeakerFilter(null)}
                  diarizationRunning={diar.lastSuccessAt !== null}
                  onEditChunk={handleEditChunk}
                  onRestoreChunk={handleRestoreChunk}
                  onChangeChunkSpeaker={handleChangeChunkSpeaker}
                  onAutoChunkSpeaker={handleAutoChunkSpeaker}
                  correctionMessage={correctionMessage}
                />
              </Panel>
            </PanelGroup>
          </Panel>
        </PanelGroup>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".json"
        className="hidden"
        onChange={handleFileSelected}
      />

      {logPaneOpen && (
        <div className="flex-1 min-h-0 border-t border-gray-700 flex flex-col bg-gray-950">
          <div className="flex items-center justify-between px-4 py-2 bg-gray-900 border-b border-gray-700 shrink-0">
            <span className="text-sm font-semibold text-indigo-300">
              LLM Call Log
              <span className="ml-2 text-xs text-gray-500 font-normal">
                {llmLogEntries.length} call{llmLogEntries.length !== 1 ? 's' : ''} · stored in
                data/llm_calls.db
              </span>
            </span>
            <button
              onClick={() => setLogPaneOpen(false)}
              className="text-gray-600 hover:text-gray-300 text-lg leading-none transition-colors"
              title="Close log"
            >
              ×
            </button>
          </div>

          {llmLogEntries.length === 0 ? (
            <p className="text-gray-600 italic text-sm text-center mt-6">
              No LLM calls yet this session.
            </p>
          ) : (
            <div className="flex-1 overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-gray-900 border-b border-gray-800">
                  <tr className="text-gray-500 text-left">
                    <th className="px-3 py-2 font-medium w-8">#</th>
                    <th className="px-3 py-2 font-medium">Time</th>
                    <th className="px-3 py-2 font-medium">Duration</th>
                    <th className="px-3 py-2 font-medium">Tokens in</th>
                    <th className="px-3 py-2 font-medium">Tokens out</th>
                    <th className="px-3 py-2 font-medium">Total</th>
                    <th className="px-3 py-2 font-medium">Model</th>
                    <th className="px-3 py-2 font-medium w-16"></th>
                  </tr>
                </thead>
                <tbody>
                  {llmLogEntries.map((entry, i) => {
                    const isExpanded = expandedLogIds.has(i);
                    return (
                      <React.Fragment key={i}>
                        <tr
                          className="border-b border-gray-800/50 hover:bg-gray-900/40 cursor-pointer"
                          onClick={() => toggleLogEntry(i)}
                        >
                          <td className="px-3 py-2 text-gray-600">{i + 1}</td>
                          <td className="px-3 py-2 text-gray-400 font-mono">
                            {new Date(entry.timestamp).toLocaleTimeString('en-US', {
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit',
                              hour12: false,
                            })}
                          </td>
                          <td className="px-3 py-2 text-gray-300 font-mono">
                            {entry.durationMs.toLocaleString()} ms
                          </td>
                          <td className="px-3 py-2 text-blue-400 font-mono">
                            {entry.promptTokens.toLocaleString()}
                          </td>
                          <td className="px-3 py-2 text-green-400 font-mono">
                            {entry.completionTokens.toLocaleString()}
                          </td>
                          <td className="px-3 py-2 text-gray-300 font-mono">
                            {entry.totalTokens.toLocaleString()}
                          </td>
                          <td className="px-3 py-2 text-gray-500 font-mono">{entry.model}</td>
                          <td className="px-3 py-2 text-gray-600 text-right">
                            {isExpanded ? '▲' : '▶'}
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="border-b border-gray-700 bg-gray-900/60">
                            <td colSpan={8} className="px-4 py-3">
                              <div className="space-y-3">
                                <div>
                                  <div className="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-1">
                                    System Prompt
                                  </div>
                                  <pre className="text-xs text-gray-400 bg-gray-950 rounded p-2 overflow-x-auto max-h-32 whitespace-pre-wrap font-mono leading-relaxed">
                                    {entry.systemPrompt}
                                  </pre>
                                </div>
                                <div>
                                  <div className="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-1">
                                    User Prompt
                                  </div>
                                  <pre className="text-xs text-gray-400 bg-gray-950 rounded p-2 overflow-x-auto max-h-40 whitespace-pre-wrap font-mono leading-relaxed">
                                    {entry.userPrompt}
                                  </pre>
                                </div>
                                <div>
                                  <div className="text-xs text-gray-500 font-semibold uppercase tracking-wide mb-1">
                                    Response
                                  </div>
                                  <pre className="text-xs text-gray-200 bg-gray-950 rounded p-2 overflow-x-auto max-h-40 whitespace-pre-wrap font-mono leading-relaxed">
                                    {entry.response}
                                  </pre>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Hidden File Input for Audio Upload */}
      <input
        type="file"
        ref={audioUploadInputRef}
        accept="audio/wav,audio/mp3,audio/mpeg"
        onChange={handleAudioFileSelected}
        className="hidden"
      />

      {/* Loading overlay for processing */}
      {isUploading && (
        <div className="fixed inset-0 bg-gray-900 bg-opacity-75 flex flex-col items-center justify-center z-50 backdrop-blur-sm">
          <div className="bg-gray-800 border border-gray-700 rounded-lg p-6 shadow-2xl flex flex-col items-center space-y-4 max-w-sm text-center font-sans">
            <div className="w-10 h-10 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin"></div>
            <p className="text-sm font-medium text-gray-200">{uploadMessage}</p>
            <p className="text-xs text-gray-500">Processing locally on your GPU/CPU sidecar</p>
          </div>
        </div>
      )}
    </div>
  );
}
