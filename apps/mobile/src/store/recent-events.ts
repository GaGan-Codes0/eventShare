import * as SecureStore from 'expo-secure-store';
import { useSyncExternalStore } from 'react';

/**
 * When you last opened each event, on this phone, so Join can list them most recent first.
 * Kept small (SecureStore values should stay under 2 KB): the newest 25 only.
 */
const KEY = 'recent-events';
const MAX = 25;
let opened: Record<string, number> = {};
const listeners = new Set<() => void>();

export async function loadRecentEvents() {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    opened = raw ? (JSON.parse(raw) as Record<string, number>) : {};
  } catch {
    opened = {};
  }
}

export function markEventOpened(id: string) {
  const next = Object.entries({ ...opened, [id]: Date.now() })
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX);
  opened = Object.fromEntries(next);
  listeners.forEach((l) => l());
  void SecureStore.setItemAsync(KEY, JSON.stringify(opened)).catch(() => undefined);
}

/** Event id → when it was last opened here (ms). Events never opened here are missing. */
export function useOpenedAt() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => opened,
  );
}
