import React from 'react';
import type { StatusView } from '../lib/serviceStatus';

const toneClass: Record<StatusView['tone'], string> = {
  ok: 'text-green-300',
  neutral: 'text-gray-200',
  warn: 'text-amber-300',
  error: 'text-red-300',
};

interface StatusDetailsProps {
  view: StatusView;
  children?: React.ReactNode;
}

export const StatusDetails: React.FC<StatusDetailsProps> = ({ view, children }) => (
  <>
    <div className={`text-sm font-semibold ${toneClass[view.tone]}`}>{view.headline}</div>
    {view.lines.map((line, i) => (
      <p key={i} className="text-gray-400 leading-snug">
        {line}
      </p>
    ))}
    {view.fix && <p className="text-gray-200 leading-snug">What to do: {view.fix}</p>}
    {children}
  </>
);
