import { SITE_URL } from '@/constants/links';

/** "482916" → "482 916" (easier to read aloud), as in the prototype. */
export function formatCode(code: string) {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

/** The invite link in QR codes and shared messages: opens Klickers if installed, otherwise a page with the code and the store. */
/**
 * The invite link (and QR code): an unguessable token, so nobody lands in an event by trying numbers.
 * The 6 digits ride along for the web page to show, and for older app builds whose scanner reads `code=`.
 */
export function joinLink(event: { joinCode: string; inviteToken?: string }) {
  return event.inviteToken ? `${SITE_URL}/j/${event.inviteToken}?code=${event.joinCode}` : `${SITE_URL}/j/${event.joinCode}`;
}

export function formatEventDate(iso: string | null) {
  if (!iso) return null;
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
}

export function timeAgo(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

/** "0:42", "4:05": a video or voice note's length, or time left. */
export function clock(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
