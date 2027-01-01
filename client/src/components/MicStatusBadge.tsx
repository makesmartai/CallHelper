import React from 'react';
import { AudioInputDevice } from '../lib/audioDevices';
import { MicLevelMeter } from './MicLevelMeter';
import { MIC_VERDICT_TEXT } from '../lib/micLevel';
import type { MicTestState } from '../lib/useMicTest';

interface MicStatusBadgeProps {
  status: 'connected' | 'ready' | 'disconnected' | 'connecting';
  devices: AudioInputDevice[];
  selectedDeviceId: string;
  activeDeviceLabel: string | null;
  onDeviceChange: (deviceId: string) => void;
  onDropdownFocus?: () => void;
  disabled?: boolean;
  listening?: boolean;
  noSignal?: boolean;
  test?: MicTestState;
  onTest?: () => void;
  onCancelTest?: () => void;
  onDismissTest?: () => void;
}

const statusConfig = {
  connected: { dot: 'bg-green-400', text: 'text-green-400', label: 'Connected' },
  ready: { dot: 'bg-green-400', text: 'text-green-400', label: 'Ready' },
  connecting: {
    dot: 'bg-yellow-400 animate-pulse',
    text: 'text-yellow-400',
    label: 'Connecting',
  },
  disconnected: { dot: 'bg-gray-500', text: 'text-gray-400', label: 'Offline' },
};

export const MicStatusBadge: React.FC<MicStatusBadgeProps> = ({
  status,
  devices,
  selectedDeviceId,
  activeDeviceLabel,
  onDeviceChange,
  onDropdownFocus,
  disabled = false,
  listening = false,
  noSignal = false,
  test = { phase: 'idle' },
  onTest,
  onCancelTest,
  onDismissTest,
}) => {
  const cfg = noSignal
    ? { dot: 'bg-red-500', text: 'text-red-400', label: 'No signal' }
    : statusConfig[status];
  const selectValue =
    devices.some((device) => device.deviceId === selectedDeviceId)
      ? selectedDeviceId
      : devices[0]?.deviceId ?? '';
  const testing = test.phase === 'running';
  const meterActive = listening || testing;

  return (
    <div className="relative">
      <div className="flex items-center gap-1.5 px-2 py-1 rounded bg-gray-800 border border-gray-700 max-w-[min(100%,420px)]">
        <span className={`inline-block w-2 h-2 rounded-full shrink-0 ${cfg.dot}`} />
        <span className="text-xs text-gray-400 shrink-0">Mic</span>
        <select
          value={selectValue}
          onChange={(event) => onDeviceChange(event.target.value)}
          onFocus={onDropdownFocus}
          disabled={disabled || devices.length === 0}
          title={
            activeDeviceLabel
              ? `Active microphone: ${activeDeviceLabel}`
              : 'Select microphone'
          }
          className="min-w-0 max-w-[160px] flex-1 bg-gray-900 border border-gray-700 rounded px-1.5 py-0.5 text-xs text-gray-200 truncate focus:outline-none focus:border-emerald-600 disabled:opacity-50"
        >
          {devices.length === 0 ? (
            <option value="">No microphones found</option>
          ) : (
            devices.map((device) => (
              <option key={device.deviceId} value={device.deviceId}>
                {device.label}
              </option>
            ))
          )}
        </select>
        <MicLevelMeter active={meterActive} />
        {onTest && !listening && (
          <button
            type="button"
            onClick={testing ? onCancelTest : onTest}
            disabled={disabled || devices.length === 0}
            title="Listen to the selected microphone for 5 seconds. Nothing is sent or saved."
            className="px-1.5 py-0.5 rounded text-xs text-gray-300 bg-gray-700 hover:bg-gray-600 disabled:opacity-40 shrink-0"
          >
            {testing ? `Stop (${test.phase === 'running' ? test.secondsLeft : 0}s)` : 'Test'}
          </button>
        )}
        <span className={`text-xs font-medium shrink-0 ${cfg.text}`}>{cfg.label}</span>
      </div>
      {(test.phase === 'done' || test.phase === 'error') && (
        <div
          role="status"
          className="absolute left-0 top-full mt-1 z-30 w-72 rounded border border-gray-600 bg-gray-900 p-3 text-xs text-gray-300 shadow-xl space-y-1"
        >
          {test.phase === 'done' ? (
            <>
              <div
                className={`text-sm font-semibold ${
                  test.summary.verdict === 'good' ? 'text-green-300' : 'text-amber-300'
                }`}
              >
                Mic test: {MIC_VERDICT_TEXT[test.summary.verdict].title}
              </div>
              <p className="text-gray-400">{MIC_VERDICT_TEXT[test.summary.verdict].advice}</p>
            </>
          ) : (
            <>
              <div className="text-sm font-semibold text-red-300">Mic test failed</div>
              <p className="text-gray-400">{test.message}</p>
            </>
          )}
          <button
            type="button"
            onClick={onDismissTest}
            className="text-gray-500 hover:text-gray-300 underline"
          >
            Dismiss
          </button>
        </div>
      )}
      {noSignal && listening && (
        <div
          role="alert"
          className="absolute left-0 top-full mt-1 z-30 w-72 rounded border border-red-800 bg-red-950 p-2 text-xs text-red-200 shadow-xl"
        >
          No microphone signal. It may be muted, unplugged, or blocked by the system.
        </div>
      )}
    </div>
  );
};
