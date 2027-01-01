import { useCallback, useEffect, useRef, useState } from 'react';
import { startAudioCapture, AudioCapture } from './ws';
import { LevelStats, MicTestSummary, summarizeMicTest } from './micLevel';
import { publishMicLevel } from './micLevelStore';

export const MIC_TEST_SECONDS = 5;

export type MicTestState =
  | { phase: 'idle' }
  | { phase: 'running'; secondsLeft: number }
  | { phase: 'done'; summary: MicTestSummary }
  | { phase: 'error'; message: string };

export function useMicTest(deviceId: string) {
  const [state, setState] = useState<MicTestState>({ phase: 'idle' });
  const captureRef = useRef<AudioCapture | null>(null);
  const timerRef = useRef<number | null>(null);
  const runRef = useRef(0);

  const cleanup = useCallback(() => {
    runRef.current += 1;
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    captureRef.current?.stop();
    captureRef.current = null;
    publishMicLevel({ rms: 0, peak: 0 });
  }, []);

  const cancel = useCallback(() => {
    cleanup();
    setState({ phase: 'idle' });
  }, [cleanup]);

  const dismiss = useCallback(() => setState({ phase: 'idle' }), []);

  const start = useCallback(async () => {
    cleanup();
    const run = runRef.current;
    const samples: LevelStats[] = [];
    setState({ phase: 'running', secondsLeft: MIC_TEST_SECONDS });
    try {
      const capture = await startAudioCapture(() => {}, {
        deviceId: deviceId || undefined,
        onLevel: (stats) => {
          samples.push(stats);
          publishMicLevel(stats);
        },
        onTrackEnded: () => {
          if (runRef.current !== run) return;
          cleanup();
          setState({ phase: 'error', message: 'The microphone was disconnected during the test.' });
        },
      });
      if (runRef.current !== run) {
        capture.stop();
        return;
      }
      captureRef.current = capture;
      let left = MIC_TEST_SECONDS;
      timerRef.current = window.setInterval(() => {
        left -= 1;
        if (left > 0) {
          setState({ phase: 'running', secondsLeft: left });
          return;
        }
        const summary = summarizeMicTest(samples);
        cleanup();
        setState({ phase: 'done', summary });
      }, 1000);
    } catch (err) {
      if (runRef.current !== run) return;
      const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err);
      cleanup();
      setState({
        phase: 'error',
        message:
          msg.includes('NotAllowed') || msg.includes('Permission')
            ? 'Microphone access was denied. Allow it in the browser and try again.'
            : msg.includes('NotFound') || msg.includes('Overconstrained')
            ? 'That microphone is not available. Pick another one.'
            : 'Could not open the microphone.',
      });
    }
  }, [cleanup, deviceId]);

  useEffect(() => cleanup, [cleanup]);

  return { state, start, cancel, dismiss };
}
