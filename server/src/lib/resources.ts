import os from 'node:os';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const options = { timeout: 1500, maxBuffer: 2 * 1024 * 1024 };
let autosave: { ms: number; bytes: number; at: number } | null = null;

export function recordAutosave(ms: number, bytes: number) {
  autosave = { ms: Math.round(ms), bytes, at: Date.now() };
}

type Counter = { seconds: number; rss: number; parent: number };
export function processTree(output: string, root: number) {
  const rows = new Map<number, Counter>();
  for (const line of output.trim().split('\n')) {
    const [pid, parent, time, rss] = line.trim().split(/\s+/);
    // BSD mm:ss.xx or Linux [days-]hh:mm:ss
    const parts = time?.split('-') ?? [];
    const clock = parts.pop()?.split(':').map(Number) ?? [];
    const seconds = Number(parts[0] ?? 0) * 86400 + clock.reduce((n, x) => n * 60 + x, 0);
    if (Number.isFinite(seconds) && Number.isFinite(Number(rss))) {
      rows.set(Number(pid), { seconds, parent: Number(parent), rss: Number(rss) * 1024 });
    }
  }
  const tree = new Map<number, Counter>();
  function visit(pid: number) {
    const row = rows.get(pid);
    if (!row || tree.has(pid)) return;
    tree.set(pid, row);
    for (const [child, counter] of rows) if (counter.parent === pid) visit(child);
  }
  visit(root);
  return tree;
}

async function processes() {
  const launcher = Number(process.env.COPILOT_LAUNCHER_PID);
  if (launcher > 1) {
    try {
      const { stdout } = await run('ps', ['-axo', 'pid=,ppid=,time=,rss='], options);
      const tree = processTree(stdout, launcher);
      if (tree.has(process.pid)) return { tree, stack: true };
    } catch { /* Restricted host. Use the backend counters below. */ }
  }
  const { user, system } = process.cpuUsage();
  const row = { parent: 0, seconds: (user + system) / 1e6, rss: process.memoryUsage.rss() };
  return { tree: new Map([[process.pid, row]]), stack: false };
}

async function memoryPressure() {
  try {
    if (process.platform === 'darwin') {
      const { stdout } = await run('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], options);
      return ({ 1: 'Normal', 2: 'Warning', 4: 'Critical' } as Record<number, string>)[Number(stdout)] ?? null;
    }
    if (process.platform === 'linux') {
      const info = await readFile('/proc/meminfo', 'utf8');
      const available = Number(info.match(/^MemAvailable:\s+(\d+)/m)?.[1]) * 1024;
      if (Number.isFinite(available)) return available / os.totalmem() < 0.1 ? 'Low available RAM' : 'Normal';
    }
  } catch { /* No pressure signal available. */ }
  return null;
}

async function counters() {
  const [app, pressure] = await Promise.all([processes(), memoryPressure()]);
  const cpus = os.cpus();
  let total = 0, idle = 0;
  for (const { times } of cpus) {
    idle += times.idle;
    total += times.idle + times.user + times.sys + times.nice + times.irq;
  }
  return { ...app, pressure, total, idle, cores: cpus.length, at: performance.now() };
}

let previous: Awaited<ReturnType<typeof counters>> | undefined;
async function sample() {
  const now = await counters();
  const before = previous;
  previous = now;
  const elapsed = before ? now.at - before.at : Infinity;
  const valid = before && elapsed > 0 && elapsed < 15000 && before.cores === now.cores && now.cores > 0;
  const ticks = now.total - (before?.total ?? 0);
  const hostCpu = valid && ticks > 0 ? 100 * (1 - (now.idle - before.idle) / ticks) : null;
  const sidecar = Number(process.env.COPILOT_SIDECAR_PID);
  function usage(entries: Map<number, Counter>) {
    let rss = 0, seconds = 0;
    for (const [pid, row] of entries) {
      rss += row.rss;
      const old = before?.tree.get(pid);
      if (old) seconds += Math.max(0, row.seconds - old.seconds);
    }
    const cpu = valid && before.stack === now.stack ? seconds * 100000 / elapsed / now.cores : null;
    return { rss, cpu };
  }
  const worker = now.stack && now.tree.get(sidecar);
  return {
    app: usage(now.tree), stack: now.stack,
    sidecar: worker ? usage(new Map([[sidecar, worker]])) : null,
    hostCpu, cores: now.cores, load: process.platform === 'win32' ? null : os.loadavg()[0],
    total: os.totalmem(), free: os.freemem(), pressure: now.pressure, autosave,
  };
}

// Share in-flight reads and limit sampling across tabs. No background timer.
let cached: ReturnType<typeof sample> | undefined;
let last = -Infinity;
export function resources() {
  if (!cached || performance.now() - last >= 2000) {
    last = performance.now();
    cached = sample();
  }
  return cached;
}
