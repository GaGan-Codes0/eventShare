import { JOIN_CODE_LENGTH } from '@eventshare/shared';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { Camera, Check, X } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '@/components/ui';
import { radius, space } from '@/constants/theme';
import { makeStyles } from '@/theme';

/** The code in a scanned invite: our klickers.app/j/ link, an older eventshare://join?code= one, or the bare code. */
export function codeFromScan(data: string): string | null {
  const text = data.trim();
  // Invite QR codes: klickers.app/j/<token>?code=482913. The token wins; the digits are for older builds.
  const token = /^https:\/\/(?:www\.)?klickers\.app\/j\/([0-9a-f]{32})\/?(?:[?#]|$)/i.exec(text)?.[1];
  if (token) return token.toLowerCase();
  const fromLink = /^https:\/\/(?:www\.)?klickers\.app\/j\/(\d+)\/?$/i.exec(text)?.[1] ?? /[?&]code=([A-Za-z0-9-]+)/.exec(text)?.[1];
  const code = (fromLink ?? text).replace(/[\s-]/g, '');
  return code.length === JOIN_CODE_LENGTH && /^\d+$/.test(code) ? code : null;
}

const FRAME = { width: 232, height: 292 };

/** Point the camera at the host's QR: on a table card, an invite or the venue screen. */
export default function JoinScan() {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const [found, setFound] = useState(false);
  const done = useRef(false);
  const line = useSharedValue(0);
  const lineStyle = useAnimatedStyle(() => ({ transform: [{ translateY: line.get() * (FRAME.height - 24) }] }));

  useEffect(() => {
    line.set(withRepeat(withTiming(1, { duration: 1100, easing: Easing.inOut(Easing.quad) }), -1, true));
  }, [line]);

  function onScan(data: string) {
    if (done.current) return;
    const code = codeFromScan(data);
    if (!code) return;
    done.current = true;
    setFound(true);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setTimeout(() => router.replace({ pathname: '/join-preview', params: { code } }), 450);
  }

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <StatusBar style="light" />
      <View style={styles.top}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => router.back()} style={styles.close}>
          <X size={20} color={LIGHT} />
        </Pressable>
        <Text variant="title" style={styles.light}>
          Scan QR code
        </Text>
      </View>

      <View style={styles.finder}>
        {permission?.granted ? (
          <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={(r) => onScan(r.data)} />
        ) : (
          // The button first and bright: it's the one thing to do on this screen until the camera is on.
          <View style={styles.ask}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Enable camera"
              onPress={() => void requestPermission()}
              style={({ pressed }) => [styles.enable, pressed && styles.enablePressed]}>
              <Camera size={22} color={INK} />
              <Text style={styles.enableText}>Enable camera</Text>
            </Pressable>
            <Text variant="h3" align="center" style={styles.light}>
              Allow the camera to scan
            </Text>
            <Text variant="caption" align="center" style={styles.dim}>
              Only to read the event’s QR code.
            </Text>
          </View>
        )}
        <View pointerEvents="none" style={styles.frame}>
          <View style={[styles.corner, styles.tl]} />
          <View style={[styles.corner, styles.tr]} />
          <View style={[styles.corner, styles.bl]} />
          <View style={[styles.corner, styles.br]} />
          {!found && <Animated.View style={[styles.line, lineStyle]} />}
        </View>
        {/* Nothing to look for until the camera is on. */}
        {permission?.granted && <View style={styles.status}>
          {found ? (
            <>
              <Check size={16} color={SAGE} />
              <Text variant="label" style={{ color: SAGE }}>
                Found your event
              </Text>
            </>
          ) : (
            <>
              <ActivityIndicator size="small" color={SAGE} />
              <Text variant="label" style={styles.light}>
                Looking for a code…
              </Text>
            </>
          )}
        </View>}
      </View>

      <View style={[styles.bottom, { paddingBottom: insets.bottom + space.lg }]}>
        <Pressable accessibilityRole="button" onPress={() => router.replace('/join-code')}>
          <Text variant="label" style={[styles.light, styles.underline]}>
            Enter the code instead
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const LIGHT = '#F4F2DF';
const SAGE = '#CDD7AB';
const INK = '#0A0D0C';

const useStyles = makeStyles(({ fonts }) => ({
  screen: { flex: 1, backgroundColor: '#0A0D0C' },
  top: { height: 54, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: space.sm + 2 },
  close: { width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.1)', alignItems: 'center', justifyContent: 'center' },
  light: { color: LIGHT },
  dim: { color: 'rgba(244,242,223,0.7)' },
  underline: { textDecorationLine: 'underline' },
  finder: { flex: 1, marginHorizontal: 14, marginTop: space.xs, borderRadius: 26, overflow: 'hidden', backgroundColor: '#1D1611', alignItems: 'center', justifyContent: 'center' },
  ask: { position: 'absolute', left: space['2xl'], right: space['2xl'], alignItems: 'center', gap: space.md, zIndex: 1 },
  enable: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    height: 58,
    paddingHorizontal: 30,
    marginBottom: space.sm,
    borderRadius: radius.full,
    backgroundColor: SAGE,
    shadowColor: SAGE,
    shadowOpacity: 0.45,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 0 },
  },
  enablePressed: { opacity: 0.85, transform: [{ scale: 0.98 }] },
  enableText: { fontFamily: fonts.sansSemiBold, fontSize: 17, lineHeight: 22, color: INK },
  frame: { width: FRAME.width, height: FRAME.height },
  corner: { position: 'absolute', width: 30, height: 30, borderColor: LIGHT },
  tl: { left: 0, top: 0, borderTopWidth: 3, borderLeftWidth: 3, borderTopLeftRadius: 14 },
  tr: { right: 0, top: 0, borderTopWidth: 3, borderRightWidth: 3, borderTopRightRadius: 14 },
  bl: { left: 0, bottom: 0, borderBottomWidth: 3, borderLeftWidth: 3, borderBottomLeftRadius: 14 },
  br: { right: 0, bottom: 0, borderBottomWidth: 3, borderRightWidth: 3, borderBottomRightRadius: 14 },
  line: {
    position: 'absolute',
    left: 12,
    right: 12,
    top: 12,
    height: 2,
    borderRadius: 1,
    backgroundColor: SAGE,
    shadowColor: SAGE,
    shadowOpacity: 0.8,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 0 },
  },
  status: {
    position: 'absolute',
    bottom: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: radius.full,
    backgroundColor: 'rgba(10,13,12,0.72)',
  },
  bottom: { alignItems: 'center', paddingTop: space.lg },
}));
