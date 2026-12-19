// The playing artist's upcoming shows: one line under artist · album, and the panel it opens.
//
// The line sits in the gap above the progress bar and takes no height of its own, because the art
// is sized from what is left over and must not change size from song to song (see `--stage-base`
// in styles.css). No shows, no line.
//
// Pandora lists only an artist's three soonest shows. With a JamBase key of the listener's own the
// list is the whole tour; without one the panel says where it stops. Either way it links to the rest.
// See plans/upcoming-shows.md.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  allDatesUrl,
  byDistance,
  cityText,
  dateText,
  distanceKm,
  distanceText,
  headline,
  leadText,
  sourceText,
  timeText,
  type Place,
  type Show,
  type Upcoming,
} from "./shows-text";

/** As `settings::Shows`. */
export interface ShowsPrefs {
  enabled: boolean;
  distance: boolean;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const root = $("shows");
const btn = $<HTMLButtonElement>("shows-btn");
const line = $("shows-line");
const panel = $("shows-panel");
const heading = $("shows-heading");
const list = $("shows-list");
const note = $("shows-note");
const order = $("shows-order");
const orderNearest = $<HTMLInputElement>("shows-order-nearest");
const credit = $<HTMLButtonElement>("shows-credit");
const further = $<HTMLButtonElement>("shows-further");
const locate = $<HTMLButtonElement>("shows-locate");
const all = $<HTMLButtonElement>("shows-all");

const locale = navigator.language;

/** Unknown until Rust answers, and nothing is looked up before then. */
let prefs: ShowsPrefs | null = null;
let playing: { track?: string; artist: string } | null = null;
const NOTHING: Upcoming = { shows: [], whole: true, jambase: false, keyed: false, problem: null };
let found = NOTHING;
/** Why the last lookup failed, or "". */
let failed = "";
let place: Place | null = null;
/** Why there is no `place`, or "". */
let placeFailed = "";
let placePending = false;
/** Which lookup an answer belongs to; a song change makes the older ones stale. */
let token = 0;

let openSettings = () => {};

/** `openSettings` shows the JamBase key's place in Settings. */
export function init(opts: { openSettings: () => void }) {
  openSettings = opts.openSettings;
}

/** The song on screen changed. `track` is Pandora's id, which a speaker can't tell us. */
export function setPlaying(next: { track?: string; artist: string }) {
  if (playing?.artist === next.artist && playing.track === next.track) return;
  const sameArtist = playing?.artist === next.artist;
  playing = next;
  // Another song by the same artist has the same shows; leave them be.
  if (sameArtist && !failed) return;
  close();
  void load();
}

async function load() {
  const mine = ++token;
  found = NOTHING;
  failed = "";
  render();
  if (!prefs?.enabled || !playing?.artist) return;
  try {
    const answer = await invoke<Upcoming>("upcoming_shows", { track: playing.track ?? null, artist: playing.artist });
    if (mine !== token) return;
    found = answer;
  } catch (e) {
    if (mine !== token) return;
    failed = String(e);
  }
  render();
  if (found.shows.length) void findPlace();
}

/** Ask where we are, once distances are wanted and there is something to measure to. */
async function findPlace() {
  if (!prefs?.distance || place || placePending) return;
  placePending = true;
  placeFailed = "";
  render();
  try {
    place = await invoke<Place>("shows_place");
  } catch (e) {
    placeFailed = String(e);
  }
  placePending = false;
  render();
}

function applyPrefs(next: ShowsPrefs) {
  const was = prefs;
  prefs = { enabled: next.enabled, distance: next.distance };
  if (!prefs.distance) {
    place = null;
    placeFailed = "";
  }
  if (was?.enabled !== prefs.enabled) {
    if (!prefs.enabled) close();
    void load();
    return;
  }
  render();
  if (found.shows.length) void findPlace();
}

/** How far a show is, as text; "" when we can't say. */
function away(s: Show): string {
  const km = place && distanceKm(place, s);
  return km === null ? "" : distanceText(km, locale);
}

function render() {
  const { shows } = found;
  const lead = headline(shows, place);
  root.hidden = !lead && !failed;
  if (root.hidden) return;
  if (!lead) {
    line.textContent = "Couldn't check for shows · Try again";
    return;
  }
  line.textContent = [leadText(found.whole, !!place), cityText(lead), dateText(lead.date, locale, new Date()), away(lead)]
    .filter(Boolean)
    .join(" · ");

  heading.textContent = playing?.artist ?? "";
  order.hidden = !place || shows.length < 2;
  list.replaceChildren(...(place && orderNearest.checked ? byDistance(shows, place) : shows).map(row));
  const status = placePending ? "Finding your location…" : placeFailed;
  note.textContent = [sourceText(found), found.problem, status].filter(Boolean).join(" ");
  credit.hidden = !found.jambase;
  // One question at a time: where you are comes first, as the rest of the tour is for finding the
  // nearest of it.
  further.hidden = !place || found.whole || found.keyed;
  locate.hidden = placePending || !!place || (!!prefs?.distance && !placeFailed);
  locate.textContent = placeFailed ? "Try location again" : "Show distance from me";
  fit();
}

/** Open the panel where it fits: above the line, or below when only that side has the room. */
function fit() {
  if (panel.hidden) return;
  const EDGE = 14; // clear of the window's edge
  const GAP = 6; // clear of the line, as in styles.css
  const at = root.getBoundingClientRect();
  const above = at.top - EDGE;
  const below = innerHeight - at.bottom - EDGE - GAP;
  panel.style.maxHeight = "";
  const down = panel.offsetHeight > above && below > above;
  panel.classList.toggle("down", down);
  panel.style.maxHeight = `${down ? below : above}px`;
}
window.addEventListener("resize", fit);

function row(s: Show): HTMLElement {
  const el = document.createElement("button");
  el.className = "show-row";
  el.disabled = !s.url;
  const part = (cls: string, text: string) => {
    const span = document.createElement("span");
    span.className = cls;
    span.textContent = text;
    return span;
  };
  const when = [dateText(s.date, locale, new Date()), s.time ? timeText(s.time, locale) : ""];
  const where = document.createElement("span");
  where.className = "show-where";
  where.append(part("show-city", cityText(s)), part("show-venue", s.venue));
  const end = document.createElement("span");
  end.className = "show-end";
  if (away(s)) end.append(part("show-away", away(s)));
  if (s.via) end.append(part("show-via", `${s.via} ↗`));
  const start = document.createElement("span");
  start.className = "show-when";
  start.append(part("show-date", when[0]), part("show-time", when[1]));
  el.append(start, where, end);
  el.addEventListener("click", () => open(s.url));
  return el;
}

function open(url: string) {
  openUrl(url).catch((e) => {
    note.textContent = `Couldn't open the browser: ${String(e)}`;
  });
}

function close() {
  panel.hidden = true;
  btn.setAttribute("aria-expanded", "false");
}

btn.addEventListener("click", () => {
  if (!found.shows.length) {
    void load();
    return;
  }
  panel.hidden = !panel.hidden;
  btn.setAttribute("aria-expanded", String(!panel.hidden));
  fit();
});
locate.addEventListener("click", () => {
  if (prefs?.distance) {
    void findPlace();
    return;
  }
  // Saved as the setting it is; the change comes back through `settings://changed`.
  invoke("shows_use_location").catch((e) => {
    placeFailed = String(e);
    render();
  });
});
order.addEventListener("change", render);
credit.addEventListener("click", () => open("https://www.jambase.com"));
further.addEventListener("click", () => {
  close();
  openSettings();
});
all.addEventListener("click", () => playing && open(allDatesUrl(playing.artist)));
window.addEventListener("click", (e) => {
  // A row redrawn by its own click is no longer inside anything, so ask the path instead.
  if (!panel.hidden && !e.composedPath().includes(root)) close();
});
window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || panel.hidden) return;
  close();
  btn.focus();
});

// The JamBase key came or went.
void listen("shows://changed", () => void load()).catch((e) => console.error("could not listen for a JamBase key", e));
void listen<{ shows: ShowsPrefs }>("settings://changed", (e) => applyPrefs(e.payload.shows)).catch((e) =>
  console.error("could not listen for settings changes", e)
);
invoke<{ shows: ShowsPrefs }>("get_settings")
  .then((s) => prefs ?? applyPrefs(s.shows))
  .catch((e) => console.error("could not read the shows settings", e));
