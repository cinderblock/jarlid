# Issues

## Editing a line's words throws away its word timings

`lineTextChanged` in `app/src/edit-lines.ts:134` deletes a line's `words` whenever the edit
changes how many words it has. Fixing a speech-engine draft almost always does ("Only I can"
→ "Molly I can", "Hits your mark" → "Hit your mark" splits/merges), so a reviewed draft loses
word-by-word highlighting on most of the lines that needed fixing. Seen on Emei — "Molly"
(2026-11-09): 33 of 71 saved lines had no word timings, although the draft had times for
nearly every word.

What it should do instead: align the edited words with the old ones (or with the heard
words, `heard_words`) and keep or interpolate their times. A one-off script that did this
for Molly's saved edit worked well: a monotone alignment by spelling similarity, gaps spaced
evenly, and a line the engine didn't hear borrowing the rhythm of a line with the same words.

Partly eased (2026-11-15, plans/lyric-editor-text-editing.md): `editText` now keeps the times of
words an edit didn't touch and leaves only the touched ones untimed. A line with an untimed word
still saves without word timing (`toTiming` needs every word), so the alignment asked for here
is still open.

## `cargo clippy -D warnings` fails on code that predates the current toolchain

With clippy 1.100, `cargo clippy --all-targets -- -D warnings` fails in both workspaces on
lints the code was written before: `chunks_exact_to_as_chunks` (`crates/audio/src/player.rs`,
`prefetch.rs`), `neg_cmp_op_on_partial_ord` (`crates/audio/src/beats.rs`),
`manual_is_multiple_of`, and unnecessary pointer casts (`app/src-tauri/src/lib.rs`). Reproduce: run it in
`crates/` or `app/src-tauri/`. Matters because a real new warning is lost among them.

## WebView2's GPU process hangs and is killed by its watchdog

Four crash dumps in `%LOCALAPPDATA%\com.camer.pandora-desktop\EBWebView\Crashpad\reports` on
2026-12-07, at 8:57, 10:04, 10:27 and 11:57 PM PST, all the GPU process (Dawn and the Intel
driver loaded), all `mov dword ptr [0],1337h` with a `GpuWatchdog` thread: Chromium killing a
GPU main thread that stopped responding. Process uptimes 15, 10, 24 and 90 minutes. WebView2
158.0.4370.61. No dumps from before that evening, the first one 40 minutes after `c92d805`
(visualizer pulls a frame per animation frame). No display-driver reset (event 4101) in the
System log.

Windows does record a reset of the Intel GPU engine within a minute of each of the four, in the
Application log (LiveKernelEvent 141,
`LKD_0x141_Tdr:C_IMAGE_igdkmd64.sys_GEN9CFL_DX10_PAGEFAULT`, driver 31.0.101.2145). The same
resets go back to at least 2026-10-12, before there was a visualizer, so it isn't the only trigger.
The machine (noook) also had blue screens with memory-corruption codes in that time, very likely
from a buggy USBip driver since replaced (2026-11-24). The resets went on after it.

Reproduce: run the app with the visualizer showing for a few hours, then look in that folder
(`cdb -z <dump> -c ".ecxr; kc"` shows the watchdog crash; msedge has no public symbols).
Matters because every kill drops every WebGPU device in the app, and before the fix in
`plans/visualizer-gpu-recovery.md` it left the main window's visualizer dead until restart.
