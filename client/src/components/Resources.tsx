import { useEffect, useRef, useState } from 'react';
import { API_BASE } from '../lib/sessionAutosave';

type Usage = { cpu: number | null; rss: number };
type Snapshot = {
  app: Usage;
  stack: boolean;
  sidecar: Usage | null;
  hostCpu: number | null;
  cores: number;
  load: number | null;
  free: number;
  total: number;
  pressure: string | null;
  autosave: { at: number; bytes: number; ms: number } | null;
};

function memory(bytes: number) {
  return bytes >= 2 ** 30 ? (bytes / 2 ** 30).toFixed(2) + ' GiB' : (bytes / 2 ** 20).toFixed(1) + ' MiB';
}

function cpu(value: number | null) {
  return value == null ? 'Sampling…' : value.toFixed(1) + '%';
}

function Readings({ data, change }: { data: Snapshot; change: number }) {
  const warnings = [];
  if (data.hostCpu != null && data.hostCpu >= 90) warnings.push('High CPU use');
  if (data.load != null && data.cores && data.load > data.cores) warnings.push('Load exceeds logical CPU count');
  if (data.pressure && data.pressure !== 'Normal') warnings.push('Memory pressure · ' + data.pressure);
  const save = data.autosave;
  return (
    <>
      <div className={warnings.length ? 'text-amber-300' : 'text-teal-300'}>
        {warnings.join(' · ') || (data.hostCpu == null ? 'Measuring CPU activity…' : 'No pressure detected in available readings')}
      </div>
      <table className="w-full text-right tabular-nums my-4">
        <thead className="text-gray-400 text-xs">
          <tr><th className="text-left">Scope</th><th>CPU</th><th>RAM</th></tr>
        </thead>
        <tbody className="divide-y divide-gray-800">
          <tr>
            <th className="py-2 text-left">{data.stack ? 'Call Copilot' : 'Backend only'}</th>
            <td>{cpu(data.app.cpu)}</td><td>{memory(data.app.rss)}</td>
          </tr>
          {data.sidecar && <tr className="text-gray-400">
            <td className="text-left py-2 pl-2">↳ Speech worker</td>
            <td>{cpu(data.sidecar.cpu)}</td><td>{memory(data.sidecar.rss)}</td>
          </tr>}
          <tr>
            <th className="py-2 text-left">Whole host</th>
            <td>{cpu(data.hostCpu)}</td><td>{memory(data.total - data.free)}</td>
          </tr>
        </tbody>
      </table>
      <dl className="grid grid-cols-[1fr_auto] gap-2 border-y border-gray-700 py-3 text-gray-300 [&_dd]:text-right tabular-nums">
        <dt>App RAM change since opening</dt><dd>{change < 0 ? '−' : '+'}{memory(Math.abs(change))}</dd>
        <dt>Host RAM capacity</dt><dd>{memory(data.total)}</dd>
        <dt>Memory pressure</dt><dd>{data.pressure ?? 'Unavailable'}</dd>
        <dt>1 min load / logical CPUs</dt><dd>{data.load?.toFixed(2) ?? '—'} / {data.cores || '—'}</dd>
        {save && <>
          <dt>Last server autosave · {new Date(save.at).toLocaleTimeString()}</dt>
          <dd>{save.ms} ms</dd>
          <dt>Audio in that snapshot</dt><dd>{memory(save.bytes)}</dd>
        </>}
      </dl>
      <p className="mt-3 text-xs text-gray-400 leading-relaxed">
        CPU is a share of total host capacity. App RAM sums resident memory and may count shared pages twice.
        Host RAM includes caches. Browser tabs and external services are excluded from app totals.
      </p>
      <p className="mt-2 text-xs text-gray-400">
        CPU use of 90% or more, load above the CPU count or elevated memory pressure can indicate contention.
      </p>
    </>
  );
}

function Monitor() {
  const [sample, setSample] = useState<{ data: Snapshot; change: number }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let disposed = false;
    let timer: number;
    let controller: AbortController;
    let baseline: Snapshot | undefined;
    async function refresh() {
      controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 6000);
      try {
        const response = await fetch(API_BASE + '/health/resources', { signal: controller.signal });
        if (!response.ok) throw new Error();
        const data: Snapshot = await response.json();
        if (disposed) return;
        if (baseline?.stack !== data.stack) baseline = data;
        setSample({ data, change: data.app.rss - baseline.app.rss });
        setFailed(false);
      } catch {
        if (!disposed) setFailed(true);
      } finally {
        clearTimeout(timeout);
        if (!disposed) timer = window.setTimeout(refresh, 3000);
      }
    }
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, []);
  if (failed) return <p role="status" className="text-amber-300">Host readings unavailable. Retrying…</p>;
  return sample ? <Readings {...sample} /> : <p role="status">Reading host counters…</p>;
}

export function Resources() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" aria-haspopup="dialog"
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium bg-gray-800 hover:bg-gray-700 text-gray-300"
        onClick={() => { dialog.current?.showModal(); setOpen(true); }}>
        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M0 8h4l2-6 4 12 2-6h4" strokeLinejoin="round" />
        </svg>
        Resources
      </button>
      <dialog ref={dialog} aria-labelledby="resources-title" onClose={() => setOpen(false)}
        className="m-auto w-[min(30rem,94vw)] rounded-xl border border-gray-700 bg-gray-900 p-5 text-sm text-gray-100 shadow-2xl backdrop:bg-black/60">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 id="resources-title" className="font-semibold text-lg">Host resources</h2>
            <p className="text-gray-400 text-xs">Updates every 3 seconds while open</p>
          </div>
          <button type="button" className="rounded px-3 py-1.5 bg-gray-800 hover:bg-gray-700"
            onClick={() => dialog.current?.close()}>Close</button>
        </div>
        {open && <Monitor />}
      </dialog>
    </>
  );
}
