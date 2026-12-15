import type { EventIdentity, EventType } from '@eventshare/shared';

export const TYPE_LABEL: Record<EventType, string> = {
  wedding: 'Wedding',
  corporate: 'Corporate',
  birthday: 'Birthday',
  other: 'Event',
};

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length > 1) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  return parts.length ? parts[0].slice(0, 2).toUpperCase() : '?';
}

/**
 * The line above the event's name on an invite. A wedding is named after the couple, so it
 * reads "the wedding of Bride & Groom" rather than being "invited to" two people.
 */
export function inviteLine(type: EventType) {
  return type === 'wedding' ? 'You’re invited to the wedding of' : 'You’re invited to';
}

type Named = Pick<EventIdentity, 'name' | 'type' | 'partner1' | 'partner2' | 'joiner' | 'organizer'>;

/** "B&G" for a wedding, else the name's initials. Stands in for a logo. */
export function monogram(e: Named) {
  if (e.type === 'wedding' && e.partner1 && e.partner2) {
    return `${e.partner1[0]}${e.joiner === 'and' ? '&' : e.joiner}${e.partner2[0]}`.toUpperCase();
  }
  return initials(e.name);
}

/** Who the welcome note is from: the couple or the organizer. Null when the host hasn't said. */
export function hostShort(e: Named) {
  if (e.type === 'wedding' && e.partner1 && e.partner2) return `${e.partner1} & ${e.partner2}`;
  return e.organizer?.trim() || null;
}

const toDate = (iso: string | null) => (iso ? new Date(iso) : null);

/** "Wednesday, 4 November 2026". */
export function longDate(iso: string | null) {
  return toDate(iso)?.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) ?? '';
}

type Days = { startsAt: string | null; endsAt?: string | null };

/**
 * An event's days in full: "Friday 4 November 2026", or over several days "Fri 19 – Sun 21
 * December 2026" (the month and year once when they're shared).
 */
export function longDates({ startsAt, endsAt }: Days) {
  const [a, b] = [toDate(startsAt), toDate(endsAt ?? null)];
  if (!a) return '';
  if (!b) return longDate(startsAt);
  const day = (d: Date, more: Intl.DateTimeFormatOptions) => d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', ...more });
  if (a.getFullYear() !== b.getFullYear()) return `${day(a, { month: 'short', year: 'numeric' })} – ${day(b, { month: 'short', year: 'numeric' })}`;
  if (a.getMonth() !== b.getMonth()) return `${day(a, { month: 'short' })} – ${day(b, { month: 'short' })} ${b.getFullYear()}`;
  return `${day(a, {})} – ${day(b, {})} ${b.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}`;
}

/** "4 Nov", or "19–21 Dec" / "30 Jan – 1 Feb" over several days. */
export function shortDates({ startsAt, endsAt }: Days) {
  const [a, b] = [toDate(startsAt), toDate(endsAt ?? null)];
  if (!a || !b) return shortDate(startsAt);
  if (a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear()) return `${a.getDate()}–${shortDate(endsAt ?? null)}`;
  return `${shortDate(startsAt)} – ${shortDate(endsAt ?? null)}`;
}

/** "4 Nov". */
export function shortDate(iso: string | null) {
  return toDate(iso)?.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) ?? '';
}

/** The disposable-camera stamp on photos: "B&G · 04.11.26". */
export function stampText(e: Named, iso: string | null) {
  const d = toDate(iso) ?? new Date();
  const date = [d.getDate(), d.getMonth() + 1, d.getFullYear() % 100].map((n) => String(n).padStart(2, '0')).join('.');
  return `${monogram(e)} · ${date}`;
}
