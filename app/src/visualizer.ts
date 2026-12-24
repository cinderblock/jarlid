// The visualizer in the main window: in the lyrics pane for a song with no lyrics, or behind the
// whole window. Drawn by visualizer-render.ts; main.ts decides when each shows, and draws the
// footer's controls for where it shows and for the next scene. The visualizer's own window is
// visualizer-window.ts.

import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { VisualizerView } from "./visualizer-render";

/** The visualizer's own window's label (visualizer.rs opens it). */
export const VISUALIZER_WINDOW = "visualizer";

// ---- the preferences ---------------------------------------------------------------
// Shaped like recents.ts: settings.json remembers them, and a `localStorage` copy lets the first
// song after launch get them right before Rust has answered.

/** Where it shows; the matching part of `settings::Visualizer`. */
export interface Prefs {
  /** In the lyrics pane, for a song with no lyrics. */
  noLyrics: boolean;
  /** Behind the whole window. */
  background: boolean;
  /** In its own window. Rust opens and closes it; this side only reads it. */
  window: boolean;
}

const CACHE_KEY = "jarlid.visualizer";
/** Fired when the preferences change, so main.ts can show or drop the views. */
export const VISUALIZER_PREF_CHANGED = "jarlid:visualizer-pref";
/** What a fresh settings.json says. */
const DEFAULTS: Prefs = { noLyrics: true, background: false, window: false };

let prefs = readCache();

export const visualizerPrefs = (): Prefs => prefs;

export function setVisualizerPrefs(next: Prefs) {
  if (next.noLyrics === prefs.noLyrics && next.background === prefs.background && next.window === prefs.window) return;
  prefs = { noLyrics: next.noLyrics, background: next.background, window: next.window };
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(prefs));
  } catch {
    // Private mode, quota, a locked profile — settings.json is what actually remembers this.
  }
  window.dispatchEvent(new CustomEvent(VISUALIZER_PREF_CHANGED));
}

function readCache(): Prefs {
  try {
    const v = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null");
    if (typeof v?.noLyrics === "boolean" && typeof v?.background === "boolean") {
      // `window` came later; an older cache doesn't have it, and Rust answers soon anyway.
      return { noLyrics: v.noLyrics, background: v.background, window: v.window === true };
    }
  } catch {
    // Unreadable, or an older build's plain "on"/"off": the defaults stand until Rust answers.
  }
  return { ...DEFAULTS };
}

// A change made anywhere — the Settings page, the footer, or the window closing itself.
void listen<{ visualizer: Prefs }>("settings://changed", (e) => setVisualizerPrefs(e.payload.visualizer)).catch((e) =>
  console.error("could not listen for settings changes", e)
);

// ---- where it shows, one click at a time ---------------------------------------------

/** The footer's steps, in click order. Each is one place only; Settings can combine them. */
export const PLACEMENTS = ["off", "pane", "behind", "window"] as const;
export type Placement = (typeof PLACEMENTS)[number];

const AS_PREFS: Record<Placement, Prefs> = {
  off: { noLyrics: false, background: false, window: false },
  pane: { noLyrics: true, background: false, window: false },
  behind: { noLyrics: false, background: true, window: false },
  window: { noLyrics: false, background: false, window: true },
};

/** The step a set of preferences counts as: the most visible place it shows. */
export function placementOf(p: Prefs): Placement {
  if (p.window) return "window";
  if (p.background) return "behind";
  if (p.noLyrics) return "pane";
  return "off";
}

export const nextPlacement = (p: Placement): Placement => PLACEMENTS[(PLACEMENTS.indexOf(p) + 1) % PLACEMENTS.length];

interface Settings {
  visualizer: Prefs;
  [rest: string]: unknown;
}

let saving: Promise<unknown> = Promise.resolve();

/**
 * Move to the next place and save it like any setting, so the Settings page and the next launch
 * agree (saving opens or closes the window; see `visualizer::apply`). Clicks queue: each reads
 * what the last one saved. Throws if the settings can't be read or written.
 */
export function cyclePlacement(): Promise<Placement> {
  const step = saving.then(async () => {
    const s = await invoke<Settings>("get_settings");
    const next = nextPlacement(placementOf(s.visualizer));
    s.visualizer = { ...s.visualizer, ...AS_PREFS[next] };
    const saved = await invoke<Settings>("set_settings", { settings: s });
    setVisualizerPrefs(saved.visualizer);
    return next;
  });
  saving = step.catch(() => {});
  return step;
}

// ---- the views -----------------------------------------------------------------------

const $ = (id: string) => document.getElementById(id) as HTMLElement;

/** Over the lyrics pane. */
export const pane = new VisualizerView(
  $("visualizer-canvas") as HTMLCanvasElement,
  $("visualizer"),
  $("visualizer-msg"),
  "pane"
);

/** Behind the whole window, under the UI. */
export const behind = new VisualizerView(
  $("visualizer-bg-canvas") as HTMLCanvasElement,
  $("visualizer-bg"),
  $("visualizer-bg-msg"),
  "behind"
);

/** Whether a picture is on screen anywhere: here, or in its own window. */
export const showing = () => pane.isShown || behind.isShown || prefs.window;

/** The world showing in the main window, if any. */
export function currentWorld(): { id: number; name: string } | null {
  const view = behind.isShown ? behind : pane.isShown ? pane : null;
  return view && { id: view.currentWorld, name: view.currentSceneName };
}

/** A new scene now, everywhere one is showing. */
export function skipScene() {
  if (pane.isShown) pane.skipScene();
  if (behind.isShown) behind.skipScene();
  if (prefs.window) {
    emitTo(VISUALIZER_WINDOW, "visualizer://skip-scene").catch((e) =>
      console.warn("could not tell the visualizer window to change scene", e)
    );
  }
}
