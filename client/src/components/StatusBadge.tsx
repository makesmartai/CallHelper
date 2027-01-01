import React, { useEffect, useRef, useState } from 'react';
import type { BadgeStatus } from '../lib/serviceStatus';

interface StatusBadgeProps {
  label: string;
  status: BadgeStatus;
  onClick?: () => void;
  title?: string;
  disabled?: boolean;
  details?: React.ReactNode;
}

const statusConfig: Record<BadgeStatus, { dot: string; text: string; label: string }> = {
  connected:    { dot: 'bg-green-400',  text: 'text-green-400',  label: 'Connected' },
  ready:        { dot: 'bg-green-400',  text: 'text-green-400',  label: 'Ready' },
  active:       { dot: 'bg-green-400',  text: 'text-green-400',  label: 'Active' },
  connecting:   { dot: 'bg-yellow-400 animate-pulse', text: 'text-yellow-400', label: 'Connecting' },
  starting:     { dot: 'bg-yellow-400 animate-pulse', text: 'text-yellow-400', label: 'Starting' },
  retrying:     { dot: 'bg-amber-400 animate-pulse',  text: 'text-amber-400',  label: 'Retrying' },
  waiting:      { dot: 'bg-sky-400',    text: 'text-sky-300',    label: 'Waiting' },
  running:      { dot: 'bg-sky-400 animate-pulse',    text: 'text-sky-300',    label: 'Running' },
  disconnected: { dot: 'bg-gray-500',   text: 'text-gray-400',   label: 'Offline' },
  notconfigured:{ dot: 'bg-gray-500',   text: 'text-gray-400',   label: 'Not set up' },
  error:        { dot: 'bg-red-500',    text: 'text-red-400',    label: 'Error' },
  mock:         { dot: 'bg-purple-400', text: 'text-purple-300', label: 'Mock' },
  paused:       { dot: 'bg-amber-400',  text: 'text-amber-400',  label: 'Paused' },
  off:          { dot: 'bg-gray-500',   text: 'text-gray-400',   label: 'Off' },
};

export const StatusBadge: React.FC<StatusBadgeProps> = ({
  label,
  status,
  onClick,
  title,
  disabled = false,
  details,
}) => {
  const cfg = statusConfig[status];
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const interactive = Boolean(details) || Boolean(onClick);
  const className = `flex items-center gap-1.5 px-2 py-1 rounded bg-gray-800 border border-gray-700 ${
    interactive && !disabled
      ? 'cursor-pointer hover:border-gray-500 transition-colors'
      : disabled
      ? 'opacity-60'
      : ''
  }`;
  const content = (
    <>
      <span className={`inline-block w-2 h-2 rounded-full ${cfg.dot}`} />
      <span className="text-xs text-gray-400">{label}</span>
      <span className={`text-xs font-medium ${cfg.text}`}>{cfg.label}</span>
    </>
  );

  if (details) {
    return (
      <div ref={wrapRef} className="relative">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-haspopup="dialog"
          title={title}
          className={className}
        >
          {content}
        </button>
        {open && (
          <div
            role="dialog"
            aria-label={`${label} status details`}
            className="absolute left-0 top-full mt-1 z-30 w-72 rounded border border-gray-600 bg-gray-900 p-3 text-xs text-gray-300 shadow-xl space-y-2"
          >
            {details}
          </div>
        )}
      </div>
    );
  }

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        title={title}
        className={className}
      >
        {content}
      </button>
    );
  }

  return (
    <div className={className} title={title}>
      {content}
    </div>
  );
};
