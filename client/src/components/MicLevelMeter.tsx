import React, { useEffect, useRef, useState } from 'react';
import { describeLevel, levelFraction, LevelStats } from '../lib/micLevel';
import { subscribeMicLevel } from '../lib/micLevelStore';

const SEGMENTS = 10;

interface MicLevelMeterProps {
  active: boolean;
}

export const MicLevelMeter: React.FC<MicLevelMeterProps> = ({ active }) => {
  const [stats, setStats] = useState<LevelStats>({ rms: 0, peak: 0 });
  const [hold, setHold] = useState(0);
  const holdAtRef = useRef(0);

  useEffect(() => {
    if (!active) {
      setStats({ rms: 0, peak: 0 });
      setHold(0);
      return;
    }
    return subscribeMicLevel((next) => {
      setStats(next);
      const fraction = levelFraction(next.peak);
      const now = performance.now();
      setHold((current) => {
        if (fraction >= current || now - holdAtRef.current > 1200) {
          holdAtRef.current = now;
          return fraction;
        }
        return current;
      });
    });
  }, [active]);

  const lit = Math.round(levelFraction(stats.rms) * SEGMENTS);
  const holdIndex = Math.min(SEGMENTS - 1, Math.round(hold * SEGMENTS) - 1);
  const label = active ? describeLevel(stats) : 'inactive';

  return (
    <span
      role="meter"
      aria-label="Microphone level"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(levelFraction(stats.rms) * 100)}
      aria-valuetext={label}
      className="flex items-end gap-px h-3 shrink-0"
      title={active ? `Input level: ${label}` : 'Input level (start a call or run the test)'}
    >
      {Array.from({ length: SEGMENTS }, (_, i) => {
        const on = active && i < lit;
        const color =
          i >= SEGMENTS - 1 ? 'bg-red-500' : i >= SEGMENTS - 3 ? 'bg-amber-400' : 'bg-green-400';
        const isHold = active && i === holdIndex && !on;
        return (
          <span
            key={i}
            className={`w-1 rounded-sm ${on ? color : isHold ? 'bg-gray-400' : 'bg-gray-700'}`}
            style={{ height: `${40 + i * 6}%` }}
          />
        );
      })}
      <span className="sr-only">Microphone level: {label}</span>
    </span>
  );
};
