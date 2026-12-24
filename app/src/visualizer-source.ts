/// <reference types="vite/client" />
// Where each visualizer world's code is on GitHub, for the name shown while it plays: a click on
// it opens the shader that draws it.

import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";

const REPO = "https://github.com/cinderblock/jarlid";

/** The files the worlds are in, under app/src. */
export const WORLD_FILES = ["visualizer-worlds-1.ts", "visualizer-worlds-2.ts", "visualizer-worlds-3.ts"];

/** Each world's file and line, by its number. */
export type WorldSources = Record<number, { file: string; line: number }>;

/** Worked out from the source by vite.config.ts as the app is built. */
declare const __WORLD_SOURCES__: WorldSources;

/** Finds each world in the files' text, by the comment that heads it ("  // 22: Ocean Waves"). */
export function findWorlds(files: { file: string; text: string }[]): WorldSources {
  const found: WorldSources = {};
  for (const { file, text } of files) {
    text.split("\n").forEach((line, i) => {
      const id = line.match(/^ {2}\/\/ (\d+): /)?.[1];
      if (id !== undefined) found[Number(id)] = { file, line: i + 1 };
    });
  }
  return found;
}

export function worldUrl(sources: WorldSources, world: number, ref: string): string {
  const at = sources[world];
  if (!at) throw new Error(`world ${world} isn't in the source map`);
  return `${REPO}/blob/${ref}/app/src/${at.file}#L${at.line}`;
}

/** Open the source of `world` in the browser: as released, or master's for a dev build, whose own
 *  commit may not be on GitHub. */
export async function openWorldSource(world: number) {
  const ref = import.meta.env.DEV ? "master" : `v${await getVersion()}`;
  await openUrl(worldUrl(__WORLD_SOURCES__, world, ref));
}
