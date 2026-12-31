import { Resources } from '../components/Resources';
import { useEffect, useRef, useState } from 'react';
import { loadSavedKeys, postKeys } from '../lib/apiKeys';

type Report = {
  speakers: string[];
  me: string;
  seconds: number;
  lines: { speaker: string | null; text: string }[];
  metrics: Record<string, number | null>;
  cue: string[] | null;
};
const fields = [
  [
    'share',
    'Talk share',
    '%',
    'Your share of labeled speaker time. Shared time counts for both voices.',
  ],
  ['wpm', 'Pace', ' wpm', 'Words per minute of labeled speech. Needs 8 seconds and 10 words.'],
  [
    'overlap',
    'Overlap',
    ' s',
    'Time you spoke alongside someone else. This can include agreement.',
  ],
  ['delay', 'Reply gap', ' s', 'Median gap after another voice, for replies within 5 seconds.'],
  [
    'volume',
    'Level change',
    ' dB',
    'Recent voiced frames compared with earlier ones. Mic position matters.',
  ],
  ['pitch', 'Pitch', ' Hz', 'Estimated recent pitch of your voice alone.'],
];
const secondary = 'rounded-lg border border-slate-600 px-4 py-2 text-sm hover:bg-slate-800';
const primary = 'rounded-lg bg-teal-300 px-5 py-2 font-semibold text-slate-950 hover:bg-teal-200';
export default function CoachPage() {
  const [phase, setPhase] = useState<'idle' | 'starting' | 'live' | 'muted'>('idle');
  const [report, setReport] = useState<Report>();
  const [me, setMe] = useState('');
  const [cloud, setCloud] = useState(false);
  const [model, setModel] = useState('');
  const [ai, setAI] = useState<string[]>();
  const [error, setError] = useState('');
  const [detail, setDetail] = useState('');
  const socket = useRef<WebSocket>();
  const capture = useRef<MediaStream>();
  const ctx = useRef<AudioContext>();
  const mic = useRef<AudioWorkletNode>();
  const generation = useRef(0);
  const paused = useRef(false);
  const selected = useRef('');
  const idle = phase === 'idle',
    live = phase === 'live';
  function release() {
    generation.current++;
    socket.current?.close();
    socket.current = undefined;
    mic.current?.disconnect();
    mic.current = undefined;
    capture.current?.getTracks().forEach((t) => t.stop());
    capture.current = undefined;
    void ctx.current?.close().catch(() => {});
    ctx.current = undefined;
    paused.current = false;
    selected.current = '';
  }
  function stop(message = '') {
    release();
    setPhase('idle');
    setError(message);
    setMe('');
    setReport(undefined);
    setCloud(false);
    setAI(undefined);
    setModel('');
  }
  useEffect(() => {
    const end = () => stop();
    window.addEventListener('pagehide', end);
    return () => {
      window.removeEventListener('pagehide', end);
      release();
    };
  }, []);
  function select(name: string, useAI: boolean) {
    selected.current = name;
    setMe(name);
    setCloud(useAI);
    setAI(undefined);
    setError('');
    setReport((old) => old && { ...old, cue: null, metrics: {} });
    socket.current?.send(
      JSON.stringify({ type: 'select', me: name, cloud: useAI, muted: paused.current }),
    );
  }
  async function start() {
    setError('');
    setPhase('starting');
    if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
      stop('Open Coach Mode on localhost to keep audio on this computer.');
      return;
    }
    const id = ++generation.current;
    const current = () => generation.current === id;
    const timer = setTimeout(() => {
      if (current() && !mic.current)
        stop('Setup timed out. Check the microphone and local sidecar.');
    }, 60000);
    try {
      const audio = (ctx.current = new AudioContext({ sampleRate: 16000 }));
      await audio.resume();
      if (!current()) return;
      const keys = loadSavedKeys();
      if (keys.huggingface || keys.openai)
        await postKeys({ huggingface: keys.huggingface, openai: keys.openai });
      if (!current()) return;
      const ws = (socket.current = new WebSocket(
        (location.protocol === 'https:' ? 'wss://' : 'ws://') +
          location.host +
          '/copilot-ws?mode=coach',
      ));
      ws.onopen = () => {
        if (current()) ws.send(JSON.stringify({ type: 'begin' }));
      };
      ws.onclose = () => {
        if (current()) stop('Connection lost. Check the CallHelper server.');
      };
      ws.onmessage = async (event) => {
        if (!current()) return;
        const msg = JSON.parse(event.data);
        if (msg.type === 'error') return stop(msg.message);
        if (msg.type === 'warning') setError(msg.message);
        if (msg.type === 'report' && msg.me === selected.current && !paused.current) {
          if (msg.me && !msg.speakers.includes(msg.me)) {
            select('', false);
            setError('Your voice left the current window. Select it again when you speak.');
          }
          setReport(msg);
          setAI(undefined);
        }
        if (msg.type === 'ai' && msg.me === selected.current && !paused.current) {
          setAI(msg.cue);
          setError('');
        }
        if (msg.type !== 'ready') return;
        setModel(msg.canUseAI ? msg.model : '');
        try {
          await audio.audioWorklet.addModule('/pcm-processor.js');
          if (!current()) return;
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: { channelCount: 1, autoGainControl: false },
          });
          if (!current()) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          capture.current = stream;
          stream.getAudioTracks()[0].onended = () => {
            if (current()) stop('Microphone disconnected.');
          };
          const processor = (mic.current = new AudioWorkletNode(audio, 'pcm-processor'));
          processor.port.onmessage = (e) => {
            if (current() && !paused.current && ws.readyState === WebSocket.OPEN) ws.send(e.data);
          };
          audio.createMediaStreamSource(stream).connect(processor);
          processor.connect(audio.destination);
          clearTimeout(timer);
          setPhase('live');
        } catch {
          if (current())
            stop('Could not start microphone. Check browser permissions and use localhost.');
        }
      };
    } catch {
      if (current())
        stop('Could not start audio. Open Coach Mode on localhost in a current browser.');
    }
  }
  function mute() {
    paused.current = live;
    capture.current?.getTracks().forEach((t) => (t.enabled = !live));
    setPhase(live ? 'muted' : 'live');
    select(me, false);
  }
  const known = !!me && report?.speakers.includes(me);
  const cue =
    phase === 'muted'
      ? ['Microphone muted', 'Resume to continue. Cloud coaching stays off.']
      : idle
        ? [
            'Listen before solving',
            'Start a session, say a sentence, then select your voice from the transcript.',
          ]
        : !report?.speakers.length
          ? [
              'Waiting for voices',
              'Speaker labels refresh about every 10 seconds. First-time model loading may take longer.',
            ]
          : !known
            ? [
                me ? 'Check your speaker label' : 'Which voice is yours?',
                'Use the recent transcript to select your own speaker. Only that voice gets feedback.',
              ]
            : ai || report?.cue || ['Listening…', 'Gathering your first measurements.'];
  return (
    <main className="mx-auto max-w-5xl p-5 sm:p-9 text-slate-100">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-5">
        <div>
          {idle && (
            <a href="/" className="text-sm text-teal-300">
              ← Call Copilot
            </a>
          )}
          <h1 className="text-2xl font-semibold tracking-tight">Personal coach</h1>
        </div>
        <div className="flex items-center gap-3">
          <Resources />
          {!idle && (
            <span className="text-sm text-slate-300">
              {live ? '● Listening' : phase === 'muted' ? 'Muted' : 'Connecting…'}
            </span>
          )}
          {idle ? (
            <button className={primary} onClick={start}>
              Start coaching
            </button>
          ) : (
            <>
              {phase !== 'starting' && (
                <button className={secondary} onClick={mute}>
                  {live ? 'Mute' : 'Resume'}
                </button>
              )}
              <button
                className="rounded-lg bg-rose-950 text-rose-200 px-4 py-2"
                onClick={() => stop()}
              >
                {phase === 'starting' ? 'Cancel' : 'Stop & clear'}
              </button>
            </>
          )}
        </div>
      </header>
      {error && (
        <p role="alert" className="my-4 text-amber-300">
          {error}
        </p>
      )}
      <section
        className="my-6 rounded-2xl bg-gradient-to-br from-teal-950 to-slate-900 p-6 sm:p-8 border border-teal-800"
        aria-live="polite"
      >
        <p className="text-xs font-semibold uppercase tracking-widest text-teal-300">
          {ai ? 'OpenAI suggestion' : 'Local coaching'}
        </p>
        <h2 className="mt-3 text-3xl font-semibold tracking-tight">{cue[0]}</h2>
        <p className="mt-2 text-slate-200">{cue[1]}</p>
        {cue[2] && (
          <blockquote className="mt-5 border-l-2 border-teal-400 pl-4 text-xl">{cue[2]}</blockquote>
        )}
      </section>
      <div className="flex flex-wrap gap-3 items-center justify-between mb-4">
        <label className="font-medium">
          My voice
          <select
            className="ml-3 rounded-md bg-slate-800 py-2 px-3"
            value={me}
            disabled={!live || !report?.speakers.length}
            onChange={(e) => select(e.target.value, false)}
          >
            <option value="">Select speaker</option>
            {[...new Set([...(report?.speakers || []), ...(me ? [me] : [])])].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <span className="text-sm text-slate-400">
          {report ? 'Last ' + report.seconds + ' seconds' : 'Rolling 60 seconds'} · Estimates
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {fields.map(([key, label, unit, help]) => {
          const n = known ? report?.metrics[key] : null;
          return (
            <button
              key={key}
              onClick={() => setDetail(help)}
              className="text-left rounded-xl border border-slate-800 bg-slate-900 hover:border-teal-600 p-4"
            >
              <div className="text-sm text-slate-400">{label}</div>
              <div className="mt-1 text-2xl tabular-nums">
                {n == null ? '—' : (key === 'volume' && n > 0 ? '+' : '') + n}
                <small className="text-sm text-slate-400">{n != null && unit}</small>
              </div>
            </button>
          );
        })}
      </div>
      <p className="mt-3 text-sm text-slate-400">
        {detail || 'Select a measurement for details. Pitch and volume cannot establish emotion.'}
      </p>
      <div className="mt-7 grid gap-6 md:grid-cols-5">
        <section className="md:col-span-3">
          <h3 className="font-semibold mb-3">Recent transcript</h3>
          <div className="space-y-2 text-sm">
            {report?.lines.length ? (
              report.lines
                .slice(-10)
                .reverse()
                .map((l, i) => (
                  <p key={i} className="break-words">
                    <strong className="mr-2 text-teal-300">
                      {l.speaker === me ? 'You' : l.speaker || 'Unclear'}
                    </strong>
                    {l.text}
                  </p>
                ))
            ) : (
              <p className="text-slate-400">Finalized speech will appear here, newest first.</p>
            )}
          </div>
        </section>
        <aside className="md:col-span-2 text-sm text-slate-300 space-y-3">
          <h3 className="font-semibold text-base text-white">Session privacy</h3>
          <p>
            Get everyone’s consent first. Local Parakeet and pyannote process microphone audio.
            Coach Mode skips session saves and AI logs.
          </p>
          <label className="flex gap-2 items-start">
            <input
              className="mt-1 accent-teal-400"
              type="checkbox"
              disabled={!live || !known || !model}
              checked={cloud}
              onChange={(e) => select(me, e.target.checked)}
            />
            <span>
              Send recent labeled text from all speakers and your metrics to OpenAI for suggestions
              {model ? ' (' + model + ')' : ''}.
            </span>
          </label>
          {live && !model && <p>Add an OpenAI key in Call Copilot to enable this option.</p>}
          <p className="text-slate-400">
            Stop clears this view. Muting stops new audio and disables AI. Requests already sent
            can’t be recalled.
          </p>
        </aside>
      </div>
    </main>
  );
}
