import { joinEventSchema } from '@eventshare/shared';
import { Redirect, useLocalSearchParams, usePathname } from 'expo-router';
import { useSyncExternalStore } from 'react';

import { getSessionUser, subscribeSession } from '@/services/api/session';
import { setShellTab } from '@/store/shell';
import { setPendingJoin } from '@/store/pending-join';

/**
 * Invite links (https://klickers.app/j/<token>?code=482913, or older …/j/482913, from the QR code or
 * a shared message) open here when Klickers is installed. Signed out, the code waits until sign in;
 * a bad code goes to Join.
 */
export default function JoinLink() {
  const params = useLocalSearchParams<{ code: string }>();
  // The path's own segment: the link's ?code= has the same name and could stand in for the token.
  const code = usePathname().split('/').filter(Boolean)[1] ?? params.code;
  const signedIn = useSyncExternalStore(subscribeSession, () => Boolean(getSessionUser()));
  const parsed = joinEventSchema.safeParse({ code });

  if (!signedIn) {
    if (parsed.success) setPendingJoin(parsed.data.code);
    return <Redirect href="/sign-in" />;
  }
  if (parsed.success) return <Redirect href={{ pathname: '/join-preview', params: { code: parsed.data.code } }} />;
  setShellTab('join');
  return <Redirect href="/events" />;
}
