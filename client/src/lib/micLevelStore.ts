import type { LevelStats } from './micLevel';

type Listener = (stats: LevelStats) => void;

const listeners = new Set<Listener>();

export function publishMicLevel(stats: LevelStats): void {
  listeners.forEach((listener) => listener(stats));
}

export function subscribeMicLevel(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
