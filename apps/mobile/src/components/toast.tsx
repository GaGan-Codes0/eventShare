import { useEffect, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { useKeyboardState } from 'react-native-keyboard-controller';
import Animated, { FadeInDown, FadeInUp } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FullWindowOverlay } from 'react-native-screens';

import { Text } from '@/components/ui';
import { radius, space } from '@/constants/theme';

/**
 * A short note ("Cover updated for every guest"), gone after a few seconds. It floats above the tab
 * bar or the screen's main button; on the camera it goes at the top, clear of the shutter.
 */
type Place = 'bottom' | 'top';
type Note = { message: string; place: Place };
let show: ((note: Note) => void) | null = null;

export function toast(message: string, place: Place = 'bottom') {
  show?.({ message, place });
}

/** Clears the tab bar, and the footer button on screens that have one. */
const ABOVE_BAR = 84;

/** Over everything, sheets included: on iPhone those sit above the app's own views. */
function Over({ children }: { children: ReactNode }) {
  return Platform.OS === 'ios' ? <FullWindowOverlay>{children}</FullWindowOverlay> : children;
}

/** Mounted once, at the root. */
export function Toaster() {
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardState((s) => (s.isVisible ? s.height : 0));
  const [note, setNote] = useState<Note | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    show = (next) => {
      clearTimeout(timer);
      setNote(next);
      timer = setTimeout(() => setNote(null), 2800);
    };
    return () => {
      show = null;
      clearTimeout(timer);
    };
  }, []);

  if (!note) return null;
  const top = note.place === 'top';
  const spot = top ? { top: insets.top + space.sm } : { bottom: keyboard ? keyboard + space.md : insets.bottom + ABOVE_BAR };
  return (
    <Over>
      <View pointerEvents="none" style={[styles.wrap, spot]}>
        <Animated.View key={note.message} entering={(top ? FadeInUp : FadeInDown).duration(220)} style={styles.toast}>
          <Text variant="label" align="center" style={styles.text} accessibilityLiveRegion="polite">
            {note.message}
          </Text>
        </Animated.View>
      </View>
    </Over>
  );
}

// Always dark, whatever the event's theme, so it reads over any screen.
const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: space.xl, right: space.xl, alignItems: 'center', zIndex: 90 },
  toast: {
    maxWidth: 320,
    paddingHorizontal: space.lg,
    paddingVertical: space.md - 2,
    borderRadius: radius.lg,
    backgroundColor: '#1E2B24',
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 8 },
  },
  text: { color: '#F4F2DF' },
});
