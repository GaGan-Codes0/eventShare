import type { EventDetail } from '@eventshare/shared';
import { Tabs } from 'expo-router/js-tabs';
import { useQueryClient } from '@tanstack/react-query';
import { CloudOff } from 'lucide-react-native';
import { useEffect, useRef } from 'react';
import { Alert, View } from 'react-native';

import { FocusStatusBar } from '@/components/focus-status-bar';
import { toast } from '@/components/toast';
import { TabBar } from '@/components/tab-bar';
import { Button, EmptyState } from '@/components/ui';
import { forgetEvent, isLeaving } from '@/features/events/leave-event';
import { backToMyEvents } from '@/features/events/open-event';
import { useCurrentEvent } from '@/features/events/use-current-event';
import { useLiveEvent } from '@/features/gallery/live';
import { ApiRequestError } from '@/services/api/client';
import { ThemeProvider, useCurrentEventTheme } from '@/theme';

/**
 * One open event, in its host's theme. Guests and photographers get Home / Camera / Album; the
 * host gets Overview / Gallery / Design / People / Rules (or the guest tabs, in guest view).
 */
export default function EventTabs() {
  const theme = useCurrentEventTheme();
  const qc = useQueryClient();
  const { id, event, managing, query } = useCurrentEvent();
  useLiveEvent(id, event?.memberCount ?? 0);
  // The moment the hosts add shots, say so, wherever the guest is in the event.
  const seen = useRef<{ status: EventDetail['refillStatus']; limit: number | null } | null>(null);
  useEffect(() => {
    if (!event) return;
    const before = seen.current;
    seen.current = { status: event.refillStatus, limit: event.photoLimit };
    if (before?.status === 'pending' && event.refillStatus === null && event.photoLimit !== null && before.limit !== null && event.photoLimit > before.limit) {
      toast(`The hosts added ${event.photoLimit - before.limit} shots to your roll`);
    }
  }, [event]);
  // The hosts removed you, or the event was deleted: nothing of it stays on this phone.
  const gone = query.error instanceof ApiRequestError && query.error.status === 404;
  const name = event?.name;
  useEffect(() => {
    if (!id || !gone || isLeaving(id)) return;
    forgetEvent(qc, id);
    Alert.alert(name ? `You’re no longer in ${name}` : 'This event isn’t available', 'The hosts removed you, or the event was deleted.');
  }, [id, gone, name, qc]);

  // Opened for the first time with no connection: nothing is known about it yet.
  if (id && !event && query.isError && !gone) {
    return (
      <ThemeProvider theme={theme}>
        <View style={{ flex: 1, justifyContent: 'center', backgroundColor: theme.colors.paper }}>
          <EmptyState
            icon={CloudOff}
            title="Can't connect"
            message={query.error.message}
            action={
              <>
                <Button label="Try again" variant="secondary" loading={query.isFetching} onPress={() => query.refetch()} />
                <Button label="Back to my events" variant="ghost" onPress={backToMyEvents} />
              </>
            }
          />
        </View>
      </ThemeProvider>
    );
  }
  return (
    <ThemeProvider theme={theme}>
      {/* Light status bar text on dark event themes. */}
      <FocusStatusBar style={theme.dark ? 'light' : 'dark'} />
      <Tabs
        tabBar={(props) => <TabBar {...props} isHost={managing} />}
        screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: theme.colors.paper } }}>
        <Tabs.Screen name="home" />
        <Tabs.Screen name="camera" />
        <Tabs.Screen name="album" />
        <Tabs.Screen name="overview" />
        <Tabs.Screen name="gallery" />
        <Tabs.Screen name="design" />
        <Tabs.Screen name="people" />
        <Tabs.Screen name="rules" />
      </Tabs>
    </ThemeProvider>
  );
}
