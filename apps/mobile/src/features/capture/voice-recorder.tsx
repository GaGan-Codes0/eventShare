import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
} from 'expo-audio';
import { Mic } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { Text } from '@/components/ui';
import { space } from '@/constants/theme';
import { defaultTheme, makeStyles } from '@/theme';
import { clock } from '@/utils/format';

export type VoiceNote = { uri: string; durationMs: number };

const MIC_STUCK = 'The microphone didn’t start. Check that this device has one and that no other app is using it, then try again.';
/** A microphone that hasn't come up by now (busy in a call, or blocked) won't: say so. */
const START_TIMEOUT_MS = 6000;
const STOP_TIMEOUT_MS = 5000;

const playbackMode = () => setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });

function within<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error(message)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * Records a voice note (AAC in an .m4a file, the phones' own high-quality preset), stopping by
 * itself when the person's remaining voice time runs out.
 *
 * The time shown comes from the app's own clock. Asking the recorder for it (useAudioRecorderState)
 * is a call that waits for the microphone, so a microphone stuck starting froze the whole app.
 */
export function useVoiceNote() {
  const [recording, setRecording] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  /** The note under way: when it started, how long it may run, and when it ended. */
  const note = useRef({ startedAt: 0, limitMs: 0, endedAt: 0 });
  const attempt = useRef(0);

  function ended() {
    note.current.endedAt ||= Date.now();
    setRecording(false);
  }
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY, (status) => {
    if (status.isFinished && note.current.startedAt) ended();
  });

  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => {
      const ms = Date.now() - note.current.startedAt;
      setElapsedMs(Math.min(ms, note.current.limitMs));
      // The recorder stops by itself at the limit and says so; this is for when it doesn't say.
      if (ms > note.current.limitMs + 1000) {
        note.current.endedAt ||= Date.now();
        setRecording(false);
      }
    }, 200);
    return () => clearInterval(timer);
  }, [recording]);

  async function start(leftMs: number) {
    const perm = await requestRecordingPermissionsAsync();
    if (!perm.granted) throw new Error('Allow Klickers to use the microphone in Settings to record voice notes.');
    const mine = ++attempt.current;
    note.current = { startedAt: 0, limitMs: 0, endedAt: 0 };
    const ready = setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true }).then(() => recorder.prepareToRecordAsync());
    try {
      await within(ready, START_TIMEOUT_MS, MIC_STUCK);
    } catch {
      // Should it come up after all, playback gets its sound back (unless another try is under way).
      const undo = () => {
        if (attempt.current === mine) void playbackMode().catch(() => undefined);
      };
      ready.then(undo, undo);
      // The system's own wording ("Failed to prepare recorder") means nothing to a guest.
      throw new Error(MIC_STUCK);
    }
    const seconds = Math.max(1, Math.floor(leftMs / 1000));
    recorder.record({ forDuration: seconds });
    note.current = { startedAt: Date.now(), limitMs: seconds * 1000, endedAt: 0 };
    setElapsedMs(0);
    setRecording(true);
  }

  async function stop(): Promise<VoiceNote | null> {
    const { startedAt, limitMs } = note.current;
    const measured = Math.min(limitMs, (note.current.endedAt || Date.now()) - startedAt);
    ended();
    try {
      await within(recorder.stop(), STOP_TIMEOUT_MS, 'The recording didn’t finish saving. Please try again.');
    } finally {
      // Back to playback, so videos and voice notes play out loud again.
      await within(playbackMode(), STOP_TIMEOUT_MS, MIC_STUCK).catch(() => undefined);
    }
    return recorder.uri ? { uri: recorder.uri, durationMs: Math.max(1, Math.round(measured)) } : null;
  }

  return { start, stop, recording, elapsedMs };
}

/** Where the viewfinder is, in Voice mode: a microphone, the time running and the time left. */
export function VoicePanel({ recording, elapsedMs, leftMs }: { recording: boolean; elapsedMs: number; leftMs: number }) {
  const styles = useStyles();
  return (
    <View style={styles.panel} accessibilityLiveRegion="polite">
      <View style={[styles.mic, recording && styles.micOn]}>
        <Mic size={30} color={recording ? '#FFFFFF' : SAGE} />
      </View>
      <Text style={styles.big}>{recording ? clock(elapsedMs) : 'Leave a voice note'}</Text>
      <Text variant="caption" align="center" style={styles.small}>
        {recording ? `${clock(Math.max(0, leftMs - elapsedMs))} left · tap the button to stop` : `${clock(leftMs)} of voice-note time left. Say a few words to the hosts.`}
      </Text>
    </View>
  );
}

const SAGE = '#CDD7AB';
const LIGHT = '#F4F2DF';

const useStyles = makeStyles(() => ({
  panel: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.lg, padding: space['2xl'], backgroundColor: '#304538' },
  mic: { width: 76, height: 76, borderRadius: 38, borderWidth: 1, borderColor: 'rgba(205,215,171,0.35)', alignItems: 'center', justifyContent: 'center' },
  micOn: { backgroundColor: '#C2412D', borderColor: '#C2412D' },
  // eventShare's own serif, like the camera's other messages.
  big: { fontFamily: defaultTheme.fonts.serif, fontSize: 30, lineHeight: 36, color: LIGHT, textAlign: 'center' },
  small: { color: 'rgba(244,242,223,0.75)', maxWidth: 260 },
}));
