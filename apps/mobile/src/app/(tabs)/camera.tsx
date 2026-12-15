import { ALLOWED_PHOTO_TYPES, HOST_PHOTO_LIMIT, type MediaKind } from '@eventshare/shared';
import { CameraView, useCameraPermissions, useMicrophonePermissions, type CameraType, type FlashMode, type FocusMode, type LensInfo } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import * as LegacyLibrary from 'expo-media-library/legacy';
import { requestPermissionsAsync as requestLibraryAccess } from 'expo-media-library';
import { File, Paths } from 'expo-file-system';
import { router, useIsFocused } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Aperture, ArrowUpRight, Camera, CloudUpload, Film, Images, Mic, SwitchCamera, Zap, ZapOff } from 'lucide-react-native';
import { memo, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Linking, Platform, Pressable, StyleSheet, View, type GestureResponderEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import Animated, { Easing, interpolate, useAnimatedStyle, useSharedValue, withDelay, withSequence, withTiming } from 'react-native-reanimated';

import { toast } from '@/components/toast';
import { Button, Text } from '@/components/ui';
import { icon, radius, space } from '@/constants/theme';
import { defaultTheme, makeStyles } from '@/theme';
import { useVoiceNote, VoicePanel } from '@/features/capture/voice-recorder';
import { NoEventYet } from '@/features/events/no-event';
import { longDate, shortDate } from '@/features/events/identity';
import { RefillAction } from '@/features/events/refill-action';
import { useShootingPhase } from '@/features/events/shooting-window';
import { lockText } from '@/features/gallery/album-view';
import { useCurrentEvent } from '@/features/events/use-current-event';
import { isBlocked } from '@/features/safety/screen';
import { endPreparing, enqueuePhoto, startPreparing } from '@/features/uploads/queue';
import { useUploadQueue } from '@/features/uploads/use-upload-queue';
import { usePreferences } from '@/store/preferences';
import { clock, plural } from '@/utils/format';

/** How long a photo just taken stays on the viewfinder before it fades. */
const SHOT_HOLD_MS = 1500;
/** Then it goes soft and dissolves into the live viewfinder over this long. */
const SHOT_FADE_MS = 800;
/** How soft the shot goes as it dissolves ("Blur away"). */
const SHOT_BLUR = 24;
/** A capture that hasn't come back by now never will: the camera is restarted so the shutter works again. */
const CAPTURE_TIMEOUT_MS = 8000;
/** A camera that isn't ready after this long gets a visible "tap to try again", never a dead shutter. */
const START_TIMEOUT_MS = 3500;

const TYPE_BY_EXT: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', heic: 'image/heic', heif: 'image/heif', png: 'image/png', webp: 'image/webp' };

/**
 * The picker hands back a re-encoded copy for some photos (iOS does this for JPEGs). When we're
 * allowed to read the library, upload the file exactly as stored in Photos instead.
 * Uses the legacy API: the new `Asset.getUri()` can't find picker-selected assets in SDK 58.
 */
async function originalFile(asset: ImagePicker.ImagePickerAsset, canReadLibrary: boolean) {
  if (canReadLibrary && asset.assetId) {
    try {
      const info = await LegacyLibrary.getAssetInfoAsync(asset.assetId, { shouldDownloadFromNetwork: true });
      const ext = info.filename.split('.').pop()?.toLowerCase() ?? '';
      if (info.localUri && TYPE_BY_EXT[ext]) return { uri: info.localUri, contentType: TYPE_BY_EXT[ext] };
    } catch {
      // Fall back to the picker's copy below.
    }
  }
  return { uri: asset.uri, contentType: asset.mimeType };
}

const UPLOADABLE = new Set<string>(ALLOWED_PHOTO_TYPES);

/**
 * RAW photos (DNG and the like) are huge and most phones can't show them, so the album takes
 * a full-resolution JPEG developed from them on this phone instead. Everything else is as is.
 */
async function uploadable(file: { uri: string; contentType?: string }) {
  if (file.contentType && UPLOADABLE.has(file.contentType)) return { uri: file.uri, contentType: file.contentType };
  const rendered = await ImageManipulator.manipulate(file.uri).renderAsync();
  const jpeg = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: 0.95 });
  return { uri: jpeg.uri, contentType: 'image/jpeg' };
}

/**
 * Deletes a temporary file once the queue has its own copy: camera captures, the picker's copies
 * and RAW renders all land in the cache. Never touches anything outside it (e.g. the photo library).
 */
function discardTemp(uri: string) {
  if (!uri.startsWith(Paths.cache.uri)) return;
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    // Best effort: the system clears the cache eventually anyway.
  }
}

type Shot = { uri: string; kind: MediaKind; contentType: string; width?: number; height?: number; durationMs?: number; takenAt: string };

const MODES: { value: MediaKind; label: string }[] = [
  { value: 'photo', label: 'Photo' },
  { value: 'video', label: 'Video' },
  { value: 'voice', label: 'Voice' },
];
/** Less than this left isn't worth starting a recording for. */
const MIN_CLIP_MS = 1000;

// iPhone lenses we offer as one-tap buttons, in order. Other lens types stay reachable by zooming.
const LENS_LABEL: Record<string, string> = { AVCaptureDeviceTypeBuiltInUltraWideCamera: '0.5×', AVCaptureDeviceTypeBuiltInWideAngleCamera: '1×', AVCaptureDeviceTypeBuiltInTelephotoCamera: 'Tele' };
const WIDE = 'AVCaptureDeviceTypeBuiltInWideAngleCamera';
const NEXT_FLASH: Record<FlashMode, FlashMode> = { off: 'auto', auto: 'on', on: 'off', screen: 'off' };
const FLASH_LABEL: Record<FlashMode, string> = { off: 'Flash off', auto: 'Flash auto', on: 'Flash on', screen: 'Flash on' };
/** How much a full pinch (about the width of the screen) zooms, as a share of the phone's maximum. */
const PINCH_ZOOM = 0.5 / 300;

const dist = (t: GestureResponderEvent['nativeEvent']['touches']) => Math.hypot(t[0].pageX - t[1].pageX, t[0].pageY - t[1].pageY);

export default function CameraScreen() {
  const styles = useStyles();
  const { id, event } = useCurrentEvent();
  const focused = useIsFocused();
  const [permission, requestPermission] = useCameraPermissions();
  const [facing, setFacing] = useState<CameraType>('back');
  const [ready, setReady] = useState(false);
  const [area, setArea] = useState<{ width: number; height: number } | null>(null);
  /** Bumped to remount the camera after a stall or a stuck capture. */
  const [camKey, setCamKey] = useState(0);
  const [stalled, setStalled] = useState(false);
  /** Videos and voice notes being checked and saved into the queue: shown, and never blocking the shutter. */
  const [saving, setSaving] = useState(0);
  const [mode, setMode] = useState<MediaKind>('photo');
  // Video recording: when it started, and a clock that ticks while it runs.
  const [recStart, setRecStart] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const [mic, requestMic] = useMicrophonePermissions();
  const voice = useVoiceNote();
  const stoppingVoice = useRef(false);
  /** The last voice note handed to the queue: a second stop must never queue (and move) it again. */
  const keptVoiceUri = useRef<string | null>(null);
  const startingVoice = useRef(false);
  /** Set the moment the shutter fires, before the screen redraws: one capture at a time. */
  const shooting = useRef(false);
  const picking = useRef(false);
  /** Photos taken but still being copied into the queue: they already count against the roll. */
  const [developing, setDeveloping] = useState(0);
  const wasRecordingVoice = useRef(false);
  const [flashMode, setFlashMode] = useState<FlashMode>('off');
  const [zoom, setZoom] = useState(0);
  const [lenses, setLenses] = useState<LensInfo[]>([]);
  const [lens, setLens] = useState(WIDE);
  const [autofocus, setAutofocus] = useState<FocusMode>('off');
  const [focusAt, setFocusAt] = useState<{ x: number; y: number } | null>(null);
  const pinch = useRef<{ dist: number; zoom: number } | null>(null);
  const tap = useRef<{ x: number; y: number; at: number } | null>(null);
  const focusTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const camera = useRef<CameraView>(null);
  const prefs = usePreferences();
  const insets = useSafeAreaInsets();
  const queue = useUploadQueue(id);
  const flash = useSharedValue(0);
  const flashStyle = useAnimatedStyle(() => ({ opacity: flash.get() }));
  // The shot just taken stays on screen for 1.5 seconds, then fades away as it uploads.
  const [justTaken, setJustTaken] = useState<{ uri: string; n: number } | null>(null);
  function showShot(uri: string) {
    setJustTaken((prev) => ({ uri, n: (prev?.n ?? 0) + 1 }));
  }

  const granted = permission?.granted ?? false;
  const phase = useShootingPhase(event);
  // Photos still on this phone count too, until the server has counted them itself.
  const limit = event?.photoLimit ?? 0;
  // No limit for this person: Infinity keeps the arithmetic simple; it's shown as ∞.
  const left = !event ? 0 : event.photoLimit === null ? Infinity : Math.max(0, event.photoLimit - event.photosUsed - queue.unreserved - developing);
  const leftLabel = Number.isFinite(left) ? String(left) : '∞';
  const outOfShots = Boolean(event) && left === 0;
  // Video and voice time left, counting recordings still on this phone.
  const videoLeft = event ? Math.max(0, event.videoLimitMs - event.videoMsUsed - queue.unreservedVideoMs) : 0;
  const voiceLeft = event ? Math.max(0, event.voiceLimitMs - event.voiceMsUsed - queue.unreservedVoiceMs) : 0;
  const recording = recStart !== null || voice.recording;
  // A recording under way when the window closes is allowed to finish.
  const shut = phase !== 'open' && !recording;
  // "That's a wrap" for whichever allowance this mode uses; the other modes may still have some.
  const out = Boolean(event) && (mode === 'photo' ? outOfShots : (mode === 'video' ? videoLeft : voiceLeft) < MIN_CLIP_MS);
  // Exactly when the live camera is on screen (see the viewfinder below).
  const cameraOn = granted && (focused || recStart !== null) && !out && !shut && mode !== 'voice';

  // Each time the camera goes away it has to say it's ready again before the shutter fires.
  const [readyFor, setReadyFor] = useState({ on: cameraOn, key: camKey });
  if (readyFor.on !== cameraOn || readyFor.key !== camKey) {
    setReadyFor({ on: cameraOn, key: camKey });
    setReady(false);
    setStalled(false);
  }
  useEffect(() => {
    if (!cameraOn || ready) return;
    const t = setTimeout(() => setStalled(true), START_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [cameraOn, ready, camKey]);

  /** A fresh camera: for a stall, a stuck capture, or a camera iOS took away while the app was in the background. */
  function restartCamera() {
    shooting.current = false;
    setCamKey((k) => k + 1);
  }

  // Back from the background with a capture still hanging: it will never come back.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && shooting.current) restartCamera();
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (recStart === null) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [recStart]);

  // Guests can be limited to the camera; photographers and the host never are.
  const rollAllowed = !event || event.allowLibraryUploads || event.role !== 'member';

  async function enableCamera() {
    const res = await requestPermission();
    if (!res.granted && !res.canAskAgain) {
      Alert.alert('Camera is off', 'Allow camera access for Klickers in Settings to take photos.', [
        { text: 'Not now', style: 'cancel' },
        { text: 'Open Settings', onPress: () => void Linking.openSettings() },
      ]);
    }
  }

  /** Straight into the upload queue as soon as it's taken, like a camera-roll pick: no preview step. */
  async function keep(shot: Shot) {
    if (!id) return;
    const slow = shot.kind !== 'photo';
    if (slow) setSaving((n) => n + 1);
    try {
      await enqueuePhoto({
        eventId: id,
        uri: shot.uri,
        kind: shot.kind,
        durationMs: shot.durationMs,
        contentType: shot.contentType,
        width: shot.width,
        height: shot.height,
        takenAt: shot.takenAt,
        source: 'camera',
        // A fresh recording is ours to take: a long video is never copied.
        move: shot.kind !== 'photo',
      });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      if (shot.kind === 'photo' && left === 1) {
        toast('That was your last shot. Roll complete', 'top');
      }
    } catch (err) {
      if (isBlocked(err)) {
        // Off the screen straight away, and never uploaded.
        setJustTaken(null);
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        Alert.alert(shot.kind === 'video' ? 'This video can’t be shared' : 'This photo can’t be shared', err.message);
      } else {
        Alert.alert(`Couldn't save the ${shot.kind === 'voice' ? 'voice note' : shot.kind}`, err instanceof Error ? err.message : 'Please try again.');
      }
    } finally {
      if (slow) setSaving((n) => n - 1);
    }
  }

  /** The shutter: a photo, start / stop a video, or start / stop a voice note. */
  function press() {
    if (mode !== 'voice' && !granted) return void enableCamera();
    // A shutter that looks dead is the worst kind of bug: say what's happening instead.
    if (mode !== 'voice' && !ready && recStart === null) {
      if (stalled) return restartCamera();
      return toast('The camera is still starting', 'top');
    }
    if (mode === 'video') return void toggleVideo();
    if (mode === 'voice') return void toggleVoice();
    void shoot();
  }

  async function toggleVideo() {
    if (!camera.current || !id) return;
    if (recStart !== null) return camera.current.stopRecording();
    if (videoLeft < MIN_CLIP_MS) return toast('No video time left for this event', 'top');
    const micOk = mic?.granted || (await requestMic()).granted;
    if (!micOk) {
      Alert.alert('Microphone is off', 'Allow microphone access for Klickers in Settings to record video with sound.', [
        { text: 'Not now', style: 'cancel' },
        { text: 'Open Settings', onPress: () => void Linking.openSettings() },
      ]);
      return;
    }
    const started = Date.now();
    setRecStart(started);
    setNow(started);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      // Stops by itself when their video time runs out. Recorded at the camera's full quality.
      const res = await camera.current.recordAsync({ maxDuration: Math.floor(videoLeft / 1000) });
      const durationMs = Math.min(videoLeft, Date.now() - started);
      if (res?.uri && durationMs >= 500) {
        const contentType = res.uri.toLowerCase().endsWith('.mov') ? 'video/quicktime' : 'video/mp4';
        void keep({ uri: res.uri, kind: 'video', contentType, durationMs, takenAt: new Date(started).toISOString() });
      }
    } catch (err) {
      Alert.alert("Couldn't record the video", err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setRecStart(null);
    }
  }

  async function toggleVoice() {
    if (!id) return;
    if (voice.recording) return finishVoice();
    // The microphone can take seconds to start: a second tap meanwhile must not start it again.
    if (startingVoice.current) return;
    if (voiceLeft < MIN_CLIP_MS) return toast('No voice-note time left for this event', 'top');
    startingVoice.current = true;
    try {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      await voice.start(voiceLeft);
    } catch (err) {
      Alert.alert("Couldn't record", err instanceof Error ? err.message : 'Please try again.');
    } finally {
      startingVoice.current = false;
    }
  }

  async function finishVoice() {
    if (stoppingVoice.current) return;
    stoppingVoice.current = true;
    try {
      const note = await voice.stop();
      // A stop that comes after the note was already kept (a double tap, or the recorder's state
      // catching up) hands back the same file, which the queue has already taken.
      if (note && note.uri === keptVoiceUri.current) return;
      if (note) keptVoiceUri.current = note.uri;
      if (note && note.durationMs >= 500) {
        void keep({ uri: note.uri, kind: 'voice', contentType: 'audio/mp4', durationMs: Math.min(note.durationMs, voiceLeft), takenAt: new Date().toISOString() });
      }
    } catch (err) {
      Alert.alert("Couldn't save the voice note", err instanceof Error ? err.message : 'Please try again.');
    } finally {
      stoppingVoice.current = false;
    }
  }

  // A voice note that stopped by itself (its time ran out) is ready to preview, like a tapped stop.
  useEffect(() => {
    if (wasRecordingVoice.current && !voice.recording && !stoppingVoice.current) void finishVoice();
    wasRecordingVoice.current = voice.recording;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice.recording]);

  async function shoot() {
    if (!camera.current || !id || shooting.current || outOfShots) return;
    shooting.current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stuck = false;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    flash.set(withSequence(withTiming(0.85, { duration: 40 }), withTiming(0, { duration: 260 })));
    try {
      // quality 1 = the camera's full-quality capture; we never recompress it after this.
      const capture = camera.current.takePictureAsync({ quality: 1, exif: true });
      const pic = await Promise.race([
        capture,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            stuck = true;
            // If it does turn up later, it's not kept: they've been told to take it again.
            capture.then((late) => discardTemp(late.uri)).catch(() => undefined);
            reject(new Error('stuck'));
          }, CAPTURE_TIMEOUT_MS);
        }),
      ]);
      showShot(pic.uri);
      setDeveloping((n) => n + 1);
      void keep({ uri: pic.uri, kind: 'photo', contentType: 'image/jpeg', width: pic.width, height: pic.height, takenAt: new Date().toISOString() }).finally(() => {
        setDeveloping((n) => n - 1);
        // The queue has its own copy; the capture goes once the on-screen preview has faded.
        setTimeout(() => discardTemp(pic.uri), SHOT_HOLD_MS + SHOT_FADE_MS + 500);
      });
    } catch (err) {
      if (stuck) {
        restartCamera();
        toast('The camera got stuck, so we restarted it. Take the photo again', 'top');
      } else {
        Alert.alert("Couldn't take the photo", err instanceof Error ? err.message : 'Please try again.');
      }
    } finally {
      clearTimeout(timer);
      shooting.current = false;
    }
  }

  function flip() {
    setFacing((f) => (f === 'back' ? 'front' : 'back'));
    setZoom(0);
    setLens(WIDE);
  }

  function chooseLens(deviceType: string) {
    void Haptics.selectionAsync();
    setLens(deviceType);
    setZoom(0);
  }

  /** Two fingers zoom; a quick single tap refocuses, with a ring where it was tapped. */
  function onTouchStart(e: GestureResponderEvent) {
    const t = e.nativeEvent.touches;
    if (t.length === 2) {
      pinch.current = { dist: dist(t), zoom };
      tap.current = null;
    } else if (t.length === 1) {
      tap.current = { x: e.nativeEvent.locationX, y: e.nativeEvent.locationY, at: Date.now() };
    }
  }

  function onTouchMove(e: GestureResponderEvent) {
    const t = e.nativeEvent.touches;
    if (t.length === 2 && pinch.current) {
      const next = pinch.current.zoom + (dist(t) - pinch.current.dist) * PINCH_ZOOM;
      setZoom(Math.min(1, Math.max(0, next)));
    } else if (tap.current && Math.hypot(e.nativeEvent.locationX - tap.current.x, e.nativeEvent.locationY - tap.current.y) > 12) {
      tap.current = null;
    }
  }

  function onTouchEnd(e: GestureResponderEvent) {
    if (e.nativeEvent.touches.length === 0) pinch.current = null;
    const t = tap.current;
    tap.current = null;
    if (!t || pinch.current || Date.now() - t.at > 300) return;
    setFocusAt({ x: t.x, y: t.y });
    // Focus once on the new view, then go back to following the scene.
    setAutofocus('on');
    clearTimeout(focusTimer.current);
    focusTimer.current = setTimeout(() => {
      setAutofocus('off');
      setFocusAt(null);
    }, 1200);
  }

  /** Holds on to background time from the start, in case they pocket the phone straight after choosing. */
  async function pickFromLibrary() {
    // A second tap while the picker is opening must not open it twice.
    if (picking.current) return;
    picking.current = true;
    startPreparing();
    try {
      await addFromLibrary();
    } catch (err) {
      Alert.alert("Couldn't add from your library", err instanceof Error ? err.message : 'Please try again.');
    } finally {
      endPreparing();
      picking.current = false;
    }
  }

  async function addFromLibrary() {
    if (!id || !event || shut) return;
    if (!rollAllowed) {
      toast('Camera-roll uploads are off for this event', 'top');
      return;
    }
    const videosOk = videoLeft >= MIN_CLIP_MS;
    if (outOfShots && !videosOk) {
      Alert.alert('Nothing left to add', `You've used all ${limit} of your photos and your video time for this event.`);
      return;
    }
    const access = await requestLibraryAccess(false, ['photo', 'video']);
    const res = await ImagePicker.launchImageLibraryAsync({
      // Videos too, while they have video time left; photos while they have shots.
      mediaTypes: outOfShots ? ['videos'] : videosOk ? ['images', 'videos'] : ['images'],
      allowsMultipleSelection: true,
      selectionLimit: 50,
      quality: 1,
      videoExportPreset: ImagePicker.VideoExportPreset.Passthrough,
      // Ask iOS for the file as stored (e.g. HEIC) instead of a converted copy.
      preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
    });
    if (res.canceled) return;
    // Photos up to their shots left, videos up to their time left; the rest are left out.
    let videoTime = videoLeft;
    const videos = res.assets.filter((a) => a.type === 'video');
    const keptVideos = videos.filter((a) => {
      const ms = Math.round(a.duration ?? 0);
      if (ms < 500 || ms > videoTime) return false;
      videoTime -= ms;
      return true;
    });
    const photos = res.assets.filter((a) => a.type !== 'video');
    const picked = photos.slice(0, Number.isFinite(left) ? left : photos.length);
    const skipped = photos.length - picked.length + videos.length - keptVideos.length;
    if (skipped > 0) {
      Alert.alert(
        `${plural(skipped, 'item')} not added`,
        `You had ${Number.isFinite(left) ? plural(left, 'photo') : 'unlimited photos'} and ${clock(videoLeft)} of video time left, so the rest weren't added.`,
      );
    }
    // One item that can't be read or copied (a RAW file, a full disk) never drops the rest.
    let failed = 0;
    // Refused by the nudity check (features/safety/screen.ts): never uploaded.
    let blocked = 0;
    for (const asset of keptVideos) {
      try {
        await enqueuePhoto({
          eventId: id,
          uri: asset.uri,
          kind: 'video',
          durationMs: Math.round(asset.duration ?? 0),
          contentType: asset.mimeType ?? (asset.uri.toLowerCase().endsWith('.mov') ? 'video/quicktime' : 'video/mp4'),
          width: asset.width,
          height: asset.height,
          source: 'library',
          // The picker's export is ours to take: a long video is never held twice.
          move: asset.uri.startsWith(Paths.cache.uri),
        });
      } catch (err) {
        if (isBlocked(err)) blocked += 1;
        else failed += 1;
      }
    }
    for (const asset of picked) {
      let original: Awaited<ReturnType<typeof uploadable>> | null = null;
      try {
        original = await uploadable(await originalFile(asset, access.granted));
        await enqueuePhoto({ eventId: id, uri: original.uri, contentType: original.contentType, width: asset.width, height: asset.height, source: 'library' });
      } catch (err) {
        if (isBlocked(err)) blocked += 1;
        else failed += 1;
      } finally {
        // Queued (the queue has its own copy) or refused: either way the picker's copy and any
        // JPEG made from a RAW file go. Only files in the cache are ever touched.
        if (original) discardTemp(original.uri);
        if (original?.uri !== asset.uri) discardTemp(asset.uri);
      }
    }
    if (blocked > 0) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      Alert.alert(
        blocked === 1 ? '1 item wasn’t added' : `${blocked} items weren’t added`,
        `${blocked === 1 ? 'It looks' : 'They look'} like nudity or sexual content, so ${blocked === 1 ? 'it wasn’t' : 'they weren’t'} uploaded. Please don't share photos like this. Klickers events are for everyone.`,
      );
    }
    if (failed > 0) {
      Alert.alert(
        `${plural(failed, 'item')} couldn't be added`,
        'This phone couldn’t read or copy them (RAW files, or the phone is full). Try saving them as JPEG first, or free up some space.',
      );
    }
    if (failed + blocked < keptVideos.length + picked.length) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  }

  if (!id) return <NoEventYet title="Your camera" />;

  // The live camera: Photo and Video modes, while there's something left to take.
  // A video being recorded keeps its camera even if you switch tabs: unmounting it would lose the clip.
  const filming = recStart !== null;
  const live = cameraOn;
  const elapsed = recStart !== null ? Math.max(0, now - recStart) : 0;
  // iPhone only: the back lenses this phone has, as 0.5× / 1× / Tele buttons.
  const lensChips =
    Platform.OS === 'ios' && facing === 'back'
      ? Object.keys(LENS_LABEL)
          .map((t) => lenses.find((l) => l.deviceType === t))
          .filter((l): l is LensInfo => Boolean(l))
      : [];

  // What's being taken, so the line under the shutter always fits the mode.
  const things = { photo: 'photos', video: 'videos', voice: 'voice notes' }[mode];
  const note = shut
    ? phase === 'closed'
      ? 'Uploads are closed for this event'
      : 'Open on the day of the event'
    : event?.role === 'host'
      ? `You’re the host. ${HOST_PHOTO_LIMIT.toLocaleString('en-US')} shots, no review`
      : event?.role !== 'member'
        ? `Your ${things} skip review and go live instantly`
        : event.requireReview
          ? `The hosts review guest ${things} before they go live`
          : !event.albumOpen
            ? lockText(event)
            : `${things.replace(/^./, (c) => c.toUpperCase())} appear live for everyone`;
  const frameWidth = area ? Math.round(Math.min(area.width, (area.height * 3) / 4)) : 0;
  const frame = area ? { width: frameWidth, height: Math.round((frameWidth * 4) / 3) } : styles.frameUnmeasured;

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      {focused && <StatusBar style="light" />}
      <View style={styles.top}>
        {live ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={FLASH_LABEL[flashMode]}
            accessibilityHint="Changes the flash: off, auto or on"
            hitSlop={6}
            onPress={() => {
              void Haptics.selectionAsync();
              setFlashMode((f) => NEXT_FLASH[f]);
            }}
            style={[styles.tool, flashMode === 'on' && styles.toolOn]}>
            {flashMode === 'off' ? <ZapOff size={icon.sm} color={LIGHT} /> : <Zap size={icon.sm} color={flashMode === 'on' ? DARK : LIGHT} />}
            {flashMode === 'auto' && <Text style={styles.toolBadge}>A</Text>}
          </Pressable>
        ) : (
          <View />
        )}
        <View pointerEvents="none" style={styles.row}>
          {event && (
            <View
              style={styles.pill}
              accessibilityLabel={
                shut
                  ? phase === 'closed'
                    ? 'The camera has closed'
                    : `The camera opens on ${longDate(event.startsAt)}`
                  : mode === 'video'
                    ? `${clock(videoLeft)} of video time left`
                    : mode === 'voice'
                      ? `${clock(voiceLeft)} of voice-note time left`
                      : Number.isFinite(left)
                        ? `${left} of ${limit} photos left`
                        : 'No photo limit'
              }>
              {event.role === 'photographer' && <Aperture size={13} color={LIGHT} />}
              <Text style={styles.pillText}>
                {shut
                  ? phase === 'closed'
                    ? 'CLOSED'
                    : `OPENS ${shortDate(event.startsAt).toUpperCase()}`
                  : mode === 'video'
                    ? `${clock(videoLeft)} LEFT`
                    : mode === 'voice'
                      ? `${clock(voiceLeft)} LEFT`
                      : Number.isFinite(left)
                        ? `${leftLabel} LEFT`
                        : 'NO LIMIT'}
              </Text>
            </View>
          )}
        </View>
      </View>

      {/* A true 4:3 picture, the shape of the photo: what's on screen is what gets saved. */}
      <View style={styles.viewfinderArea} onLayout={(e) => setArea(e.nativeEvent.layout)}>
        <View style={[styles.viewfinder, frame]}>
          {shut ? (
            <View style={styles.idle}>
              <View style={styles.lens}>
                <Film size={25} color={SAGE} strokeWidth={icon.stroke} />
              </View>
              <Text style={styles.wrapTitle}>
                {phase === 'closed' ? 'That’s a ' : 'Almost '}
                <Text style={[styles.wrapTitle, styles.wrapItalic]}>{phase === 'closed' ? 'wrap.' : 'time.'}</Text>
              </Text>
              <Text variant="caption" align="center" style={styles.wrapText}>
                {phase === 'closed' ? `The camera closed 48 hours after the ${event?.endsAt ? 'last day' : 'event day'}. Thank you for shooting.` : `The camera opens on ${longDate(event?.startsAt ?? null)}.`}
              </Text>
              {phase === 'closed' && <Button label="See the album" onPress={() => router.navigate('/(tabs)/album')} />}
            </View>
          ) : out ? (
            <View style={styles.idle}>
              <View style={styles.lens}>{mode === 'voice' ? <Mic size={25} color={SAGE} strokeWidth={icon.stroke} /> : <Film size={25} color={SAGE} strokeWidth={icon.stroke} />}</View>
              <Text style={styles.wrapTitle}>
                That’s a <Text style={[styles.wrapTitle, styles.wrapItalic]}>wrap.</Text>
              </Text>
              <Text variant="caption" align="center" style={styles.wrapText}>
                {mode === 'photo'
                  ? `All ${limit} shots on your roll are in the album. Thank you for shooting.`
                  : mode === 'video'
                    ? `You've used all ${clock(event?.videoLimitMs ?? 0)} of your video time. Thank you for filming.`
                    : `You've used your ${clock(event?.voiceLimitMs ?? 0)} of voice notes. Thank you for the kind words.`}
              </Text>
              {mode === 'photo' && event?.role === 'member' && <RefillAction event={event} textStyle={styles.wrapText} variant="secondary" />}
              <Button label="See the album" onPress={() => router.navigate('/(tabs)/album')} />
            </View>
          ) : mode === 'voice' ? (
            <VoicePanel recording={voice.recording} elapsedMs={voice.elapsedMs} leftMs={voiceLeft} />
          ) : granted && (focused || filming) ? (
            <CameraView
              key={camKey}
              ref={camera}
              style={StyleSheet.absoluteFill}
              mode={mode === 'video' ? 'video' : 'picture'}
              facing={facing}
              flash={facing === 'front' && flashMode === 'on' ? 'screen' : flashMode}
              zoom={zoom}
              autofocus={autofocus}
              selectedLens={facing === 'back' ? lens : undefined}
              onAvailableLensesChanged={(e) => setLenses(e.lenses)}
              onCameraReady={() => setReady(true)}
            />
          ) : (
            <View style={styles.idle}>
              <View style={styles.lens}>
                <Camera size={25} color={SAGE} strokeWidth={icon.stroke} />
              </View>
              <Text style={styles.wrapTitle} accessibilityRole="header">
                Be here.{'\n'}
                <Text style={[styles.wrapTitle, styles.wrapItalic]}>Keep a little of it.</Text>
              </Text>
              {!granted && (
                <Pressable accessibilityRole="button" onPress={enableCamera} style={styles.enable}>
                  <Text variant="label" style={styles.light}>
                    Enable camera
                  </Text>
                  <ArrowUpRight size={16} color={LIGHT} />
                </Pressable>
              )}
            </View>
          )}
          {live && prefs.cameraGrid && (
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              {[1, 2].map((i) => (
                <View key={`v${i}`} style={[styles.gridLine, { left: `${(i * 100) / 3}%`, top: 0, bottom: 0, width: StyleSheet.hairlineWidth }]} />
              ))}
              {[1, 2].map((i) => (
                <View key={`h${i}`} style={[styles.gridLine, { top: `${(i * 100) / 3}%`, left: 0, right: 0, height: StyleSheet.hairlineWidth }]} />
              ))}
            </View>
          )}
          {live && (
            <View style={StyleSheet.absoluteFill} onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchEnd}>
              {focusAt && <View pointerEvents="none" style={[styles.focusRing, { left: focusAt.x - 32, top: focusAt.y - 32 }]} />}
            </View>
          )}
          {recStart !== null && (
            <View style={styles.recBadge} accessibilityLiveRegion="polite">
              <View style={styles.recDot} />
              <Text style={styles.recText}>
                {clock(elapsed)} / {clock(videoLeft)}
              </Text>
            </View>
          )}
          {live && (lensChips.length > 1 || zoom > 0.005) && (
            <View style={styles.zoomRow}>
              {lensChips.length > 1 ? (
                lensChips.map((l) => {
                  const on = lens === l.deviceType;
                  return (
                    <Pressable
                      key={l.deviceType}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: on }}
                      accessibilityLabel={l.localizedName}
                      hitSlop={4}
                      onPress={() => chooseLens(l.deviceType)}
                      style={[styles.zoomChip, on && styles.zoomChipOn]}>
                      <Text style={[styles.zoomText, on && styles.zoomTextOn]}>{on && zoom > 0.005 ? 'Zoom' : LENS_LABEL[l.deviceType]}</Text>
                    </Pressable>
                  );
                })
              ) : (
                <Pressable accessibilityRole="button" accessibilityLabel="Reset zoom" hitSlop={4} onPress={() => setZoom(0)} style={[styles.zoomChip, styles.zoomChipOn]}>
                  <Text style={[styles.zoomText, styles.zoomTextOn]}>1×</Text>
                </Pressable>
              )}
            </View>
          )}
          {live && stalled && !ready && (
            <Pressable accessibilityRole="button" accessibilityHint="Restarts the camera" onPress={restartCamera} style={[StyleSheet.absoluteFill, styles.idle]}>
              <View style={styles.lens}>
                <Camera size={25} color={SAGE} strokeWidth={icon.stroke} />
              </View>
              <Text variant="caption" align="center" style={styles.wrapText}>
                The camera didn{'’'}t start. Another app may be using it.
              </Text>
              <View style={styles.enable}>
                <Text variant="label" style={styles.light}>
                  Tap to try again
                </Text>
              </View>
            </Pressable>
          )}
          <ShotPreview shot={justTaken} />
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.flash, flashStyle]} />
        </View>
      </View>

      <View style={styles.modes} accessibilityRole="tablist">
        {MODES.map((m) => {
          const on = mode === m.value;
          return (
            <Pressable
              key={m.value}
              accessibilityRole="tab"
              accessibilityState={{ selected: on, disabled: recording }}
              disabled={recording}
              hitSlop={8}
              onPress={() => {
                void Haptics.selectionAsync();
                setMode(m.value);
              }}>
              <Text style={[styles.modeText, on && styles.modeOn, recording && !on && { opacity: 0.35 }]}>{m.label.toUpperCase()}</Text>
            </Pressable>
          );
        })}
      </View>

      <View style={styles.controls}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={rollAllowed ? 'Add from your photos' : 'Camera-roll uploads are off'}
          disabled={shut}
          onPress={() => void pickFromLibrary()}
          style={[styles.round, (!rollAllowed || shut) && styles.roundOff]}>
          <Images size={22} color={rollAllowed && !shut ? LIGHT : 'rgba(244,242,223,0.35)'} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={mode === 'photo' ? 'Take photo' : recording ? 'Stop recording' : mode === 'video' ? 'Record video' : 'Record a voice note'}
          // Only off when the viewfinder says why (the roll is done, or the camera is closed).
          disabled={out || shut}
          onPress={press}
          style={({ pressed }) => [styles.shutter, (out || shut || (mode !== 'voice' && (!granted || (!ready && recStart === null)))) && { opacity: 0.4 }, pressed && { transform: [{ scale: 0.94 }] }]}>
          {mode === 'photo' ? (
            <View style={styles.shutterInner} />
          ) : (
            <View style={styles.recWrap}>
              <View style={recording ? styles.recStop : styles.recStart} />
            </View>
          )}
        </Pressable>
        {mode === 'voice' ? (
          // Keeps the shutter centred.
          <View style={styles.roundSpacer} />
        ) : (
          <Pressable accessibilityRole="button" accessibilityLabel="Switch camera" disabled={recording} onPress={flip} style={styles.round}>
            <SwitchCamera size={22} color={LIGHT} />
          </Pressable>
        )}
      </View>
      <View style={styles.footnote}>
        {saving > 0 ? (
          <View style={styles.row}>
            <CloudUpload size={14} color={SAGE} />
            <Text variant="caption" style={styles.noteText}>
              Saving your clip… you can keep shooting
            </Text>
          </View>
        ) : queue.pending > 0 ? (
          <View style={styles.row}>
            <CloudUpload size={14} color={SAGE} />
            <Text variant="caption" style={styles.noteText}>
              {queue.pending} uploading · safe on this phone until done
            </Text>
          </View>
        ) : (
          <Text variant="caption" align="center" style={styles.noteText}>
            {note}
          </Text>
        )}
      </View>
    </View>
  );
}

// The camera is always dark, whatever the event's theme: it's about the picture, not the page.
const DARK = '#0B0F0D';
const LIGHT = '#F4F2DF';
const SAGE = '#CDD7AB';
const REC = '#E5484D';

/**
 * The photo just taken, over the viewfinder for 1.5 seconds, then fading and settling back
 * until the live camera shows again. Its own component (memoised) so the camera screen's
 * re-renders never reset the fade part-way, and always mounted so it stays above the
 * Android camera preview.
 */
const ShotPreview = memo(function ShotPreview({ shot }: { shot: { uri: string; n: number } | null }) {
  const styles = useStyles();
  // Animated on the UI thread, so the fade stays smooth while the phone is busy uploading and
  // finding faces in the shot.
  // 1 = the shot fully there, 0 = gone. On the way out it goes soft (the sharp copy fades off the
  // blurred one) and dissolves into the live view.
  const level = useSharedValue(0);
  const style = useAnimatedStyle(() => ({ opacity: interpolate(1 - level.get(), [0, 0.35, 1], [1, 0.9, 0]) }));
  const sharp = useAnimatedStyle(() => ({ opacity: interpolate(1 - level.get(), [0, 0.5], [1, 0], 'clamp') }));
  // The shot whose fade has finished: once it matches, the layer is emptied.
  const [doneN, setDoneN] = useState(0);
  const uri = shot && shot.n !== doneN ? shot.uri : null;
  useEffect(() => {
    if (!shot) return;
    level.set(withSequence(withTiming(1, { duration: 0 }), withDelay(SHOT_HOLD_MS, withTiming(0, { duration: SHOT_FADE_MS, easing: Easing.inOut(Easing.cubic) }))));
    const clear = setTimeout(() => setDoneN(shot.n), SHOT_HOLD_MS + SHOT_FADE_MS + 50);
    return () => clearTimeout(clear);
  }, [shot, level]);
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, uri ? styles.justTaken : null, style]}>
      {uri && (
        <>
          <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" transition={0} blurRadius={SHOT_BLUR} />
          <Animated.View style={[StyleSheet.absoluteFill, sharp]}>
            <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" transition={0} />
          </Animated.View>
          <View style={styles.uploadingTag}>
            <CloudUpload size={14} color={LIGHT} />
            <Text style={styles.uploadingText}>Uploading</Text>
          </View>
        </>
      )}
    </Animated.View>
  );
});

const useStyles = makeStyles(({ colors, fonts }) => ({
  screen: { flex: 1, backgroundColor: DARK },
  top: { height: 34, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  light: { color: LIGHT },
  flex: { flex: 1, minWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 11, paddingVertical: 5, borderRadius: radius.full, borderWidth: 1.5, borderColor: colors.primary },
  pillText: { fontFamily: fonts.mono, fontSize: 12, lineHeight: 14, letterSpacing: 0.7, color: LIGHT },
  viewfinderArea: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  viewfinder: { overflow: 'hidden', backgroundColor: '#1A221E' },
  frameUnmeasured: { flex: 1, alignSelf: 'stretch' },
  idle: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.lg, padding: space['2xl'], backgroundColor: '#304538' },
  lens: { width: 58, height: 58, borderRadius: 29, borderWidth: 1, borderColor: 'rgba(205,215,171,0.35)', alignItems: 'center', justifyContent: 'center' },
  // eventShare's own serif here, whatever the event's heading font (as in the design).
  wrapTitle: { fontFamily: defaultTheme.fonts.serif, fontSize: 30, lineHeight: 34, letterSpacing: -0.6, color: LIGHT, textAlign: 'center' },
  wrapItalic: { fontFamily: defaultTheme.fonts.serifItalic, color: SAGE },
  wrapText: { color: 'rgba(244,242,223,0.78)', maxWidth: 240 },
  enable: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44, paddingHorizontal: space.lg, borderRadius: 10, borderWidth: 1, borderColor: 'rgba(205,215,171,0.45)' },
  flash: { backgroundColor: colors.white },
  // Shown the instant the shot is taken; the photo paints over it a moment later.
  justTaken: { backgroundColor: '#1A221E' },
  uploadingTag: {
    position: 'absolute',
    left: 14,
    bottom: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.full,
    backgroundColor: 'rgba(14,18,16,0.55)',
  },
  uploadingText: { fontFamily: fonts.sansSemiBold, fontSize: 12.5, lineHeight: 16, color: LIGHT },
  tool: { width: 32, height: 32, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.1)' },
  toolOn: { backgroundColor: LIGHT },
  toolBadge: { position: 'absolute', right: 6, bottom: 4, fontFamily: fonts.mono, fontSize: 8, lineHeight: 9, color: LIGHT },
  gridLine: { position: 'absolute', backgroundColor: 'rgba(255,255,255,0.45)' },
  focusRing: { position: 'absolute', width: 64, height: 64, borderRadius: 8, borderWidth: 1.5, borderColor: '#FFD60A' },
  zoomRow: { position: 'absolute', bottom: space.lg, alignSelf: 'center', flexDirection: 'row', gap: 4, padding: 3, borderRadius: radius.full, backgroundColor: 'rgba(0,0,0,0.35)' },
  zoomChip: { minWidth: 36, height: 30, paddingHorizontal: 6, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center' },
  zoomChipOn: { backgroundColor: 'rgba(0,0,0,0.5)' },
  zoomText: { fontFamily: fonts.mono, fontSize: 11, lineHeight: 13, color: LIGHT },
  zoomTextOn: { color: '#FFD60A' },
  controls: { paddingTop: space.sm, paddingHorizontal: 30, paddingBottom: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  round: { width: 50, height: 50, borderRadius: 25, backgroundColor: 'rgba(255,255,255,0.1)', alignItems: 'center', justifyContent: 'center' },
  roundSpacer: { width: 50, height: 50 },
  roundOff: { backgroundColor: 'rgba(255,255,255,0.06)' },
  shutter: { width: 72, height: 72, borderRadius: 36, borderWidth: 2, borderColor: colors.primary, padding: 5 },
  shutterInner: { flex: 1, borderRadius: 31, backgroundColor: LIGHT },
  recWrap: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  recStart: { width: 52, height: 52, borderRadius: 26, backgroundColor: REC },
  recStop: { width: 28, height: 28, borderRadius: 7, backgroundColor: REC },
  recBadge: {
    position: 'absolute',
    top: space.md,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    height: 30,
    borderRadius: radius.full,
    backgroundColor: 'rgba(0,0,0,0.5)',
  },
  recDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: REC },
  recText: { fontFamily: fonts.mono, fontSize: 13, lineHeight: 16, color: '#FFFFFF' },
  modes: { flexDirection: 'row', justifyContent: 'center', gap: space['2xl'], paddingTop: space.sm },
  modeText: { fontFamily: fonts.mono, fontSize: 12, lineHeight: 16, letterSpacing: 1.4, color: 'rgba(244,242,223,0.55)' },
  footnote: { alignItems: 'center', paddingHorizontal: space['2xl'], paddingBottom: space.xl },
  noteText: { fontSize: 12, lineHeight: 16, color: 'rgba(244,242,223,0.6)' },
  modeOn: { color: '#FFD60A' },
}));
