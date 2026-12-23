# Jarlid — project instructions

## Version bumps are their own commit, and never your idea

**A version bump commit contains only version numbers.** Never mix a bump into a commit that
also carries a feature, a fix, or an icon change. All four sites move together, in one
commit of their own:

- `app/package.json`
- `app/src-tauri/tauri.conf.json`
- `app/src-tauri/Cargo.toml`
- `app/src-tauri/Cargo.lock`

Copy the existing pattern — `7a7b40d` (`v1.3.3: …`), `266ed15` (`v1.3.4: …`): a four-file,
version-only diff whose subject starts with the new `vX.Y.Z`. The release workflow derives
the version from the git tag, so that commit is what the tag points at.

**Never change a version number unless changing it is the task you were given.** Not to
"finish" a bump someone else started, not to fix an inconsistency you noticed, not as part of
shipping a feature. If the four files disagree, say so and leave them alone — a disagreement
means someone is mid-decision about the next release, and that decision isn't yours.

## "Publish" means an app release

When asked to publish a finished feature, that includes an app release, not only the feature's
own artefact (such as an `autosync-v*` engine release). The installed app updates itself from
`releases/latest`, so a change is not published until an app release carries it.

- Minor bump when the release has new features, patch when it has only fixes. It carries every
  unreleased change since the last tag, including other sessions' work.
- Build and commit the work with no version change. Bump last, in its own commit as above,
  after re-reading `git log` so the number builds on the baseline that exists then. Check that
  the four version sites agree first; the subject summarises everything since the last tag.
- The tag and CI publish the release; never publish from a CLI. Afterwards confirm the release
  run's `conclusion` and that the assets are attached.
- Without "publish", the version is still never your call.

## Layout notes that are easy to get wrong

- **There is no `Cargo.toml` at the repo root.** `crates/` is its own cargo workspace
  (`audio`, `engine`, `pandora`); the Tauri app is a separate manifest at `app/src-tauri/`.
  Running `cargo` from the repo root fails.
- `bun run build` in `app/` is `tsc && vite build`. The dev server is port 1420, `strictPort`.
- `cargo fmt` with no arguments reformats pre-existing code you did not touch: there is no
  `rustfmt.toml` and the code is wider than rustfmt's 100-column default, so `cargo fmt` in
  `app/src-tauri` or `cargo fmt --all` in `crates/` rewrites files all over the tree. Format only
  the files you edited (`rustfmt <file>`, or `rustfmt --check <file>`) and fix only your own
  hunks. Never commit a repo-wide reformat; it would collide with every other session's
  uncommitted work. There is no prettier config either, so `bunx prettier` reformats the whole
  repo.

## UI

Every control on the Settings page is drawn by the app, not the platform: no native
`<select>`, no UA-drawn radios or checkboxes. Never `title=`: put the information inline or
use `attachTip` in `main.ts`.
