// What the upcoming-shows line and panel say: distances, dates, and which show to lead with.
//
// Pure, so it can be tested without a DOM. The elements are in shows.ts.

/** One show, as the `upcoming_shows` command describes it. */
export interface Show {
  /** `YYYY-MM-DD`, at the venue. */
  date: string;
  /** `HH:MM`, at the venue, when it is known. */
  time: string | null;
  venue: string;
  city: string;
  region: string;
  latitude: number | null;
  longitude: number | null;
  url: string;
  via: string;
}

export interface Place {
  latitude: number;
  longitude: number;
}

const EARTH_KM = 6371;
const KM_PER_MILE = 1.609344;

/** Straight-line distance in km; `null` for a show with no coordinates. */
export function distanceKm(from: Place, show: Show): number | null {
  if (show.latitude === null || show.longitude === null) return null;
  const rad = Math.PI / 180;
  const dLat = (show.latitude - from.latitude) * rad;
  const dLon = (show.longitude - from.longitude) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(from.latitude * rad) * Math.cos(show.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * The show to put on the line: the nearest, once we know where here is, and until then the
 * soonest. `shows` is soonest first, so of several nights at one venue this is the first.
 */
export function headline(shows: Show[], from: Place | null): Show | undefined {
  if (!from) return shows[0];
  const away = (s: Show) => distanceKm(from, s) ?? Infinity;
  return shows.reduce<Show | undefined>((best, s) => (!best || away(s) < away(best) ? s : best), undefined);
}

/** Countries that give road distances in miles. */
const MILES = new Set(["US", "GB", "LR", "MM"]);

/** A distance in the locale's unit, with the space in it unbreakable. */
export function distanceText(km: number, locale: string): string {
  const miles = MILES.has(new Intl.Locale(locale).maximize().region ?? "");
  const n = Math.round(miles ? km / KM_PER_MILE : km);
  const unit = miles ? "mi" : "km";
  return n < 1 ? `under 1\u00a0${unit}` : `${n.toLocaleString(locale)}\u00a0${unit}`;
}

/**
 * The day of a show, as the venue's calendar has it. The year is added only when leaving it out
 * would mislead: a show more than about ten months off.
 */
export function dateText(date: string, locale: string, now: Date): string {
  // Noon local, so no time zone can move it to another day.
  const day = new Date(`${date}T12:00:00`);
  const far = day.getTime() - now.getTime() > 300 * 86_400_000;
  return day.toLocaleDateString(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(far ? { year: "numeric" } : {}),
  });
}

/** `19:30` in the locale's clock. It is the venue's local time, so no zone is applied. */
export function timeText(time: string, locale: string): string {
  return new Date(`2000-01-01T${time}:00`).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
}

/** "Las Vegas, NV", or just the city where the list has no region. */
export const cityText = (s: Show) => [s.city, s.region].filter(Boolean).join(", ");

/** Every date an artist has: Pandora's list stops at three. */
export const allDatesUrl = (artist: string) =>
  `https://www.songkick.com/search?${new URLSearchParams({ query: artist, type: "artists" })}`;
