import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { WORLD_NAMES } from "./visualizer-scenes";
import { WORLD_FILES, findWorlds, worldUrl } from "./visualizer-source";

const files = WORLD_FILES.map((file) => ({ file, text: readFileSync(`${import.meta.dir}/${file}`, "utf8") }));
const sources = findWorlds(files);

test("every world's link lands on the line that names it", () => {
  WORLD_NAMES.forEach((name, id) => {
    const at = sources[id];
    const text = files.find((f) => f.file === at.file)!.text;
    expect(text.split("\n")[at.line - 1]).toContain(`// ${id}: ${name}`);
  });
  expect(Object.keys(sources)).toHaveLength(WORLD_NAMES.length);
});

test("a link is to the file as released", () => {
  expect(worldUrl(sources, 22, "v1.2.3")).toMatch(
    /^https:\/\/github\.com\/cinderblock\/jarlid\/blob\/v1\.2\.3\/app\/src\/visualizer-worlds-3\.ts#L\d+$/
  );
});
