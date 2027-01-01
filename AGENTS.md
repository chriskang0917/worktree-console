# Agent Instructions

`AGENTS.md` is the canonical source of repository agent instructions; `CLAUDE.md` only imports it.

## Tests

- Inside a herdr or Rex tab, always run tests as
  `env -u HERDR_ENV -u HERDR_PANE_ID -u HERDR_WORKSPACE_ID -u HERDR_TAB_ID -u TERM_PROGRAM -u REX_BLOCK npm test`.
  Otherwise the handoff tests (and others that open tabs) open real tabs in
  your herdr or Rex session.
- The focus band, `/focus-show` and tool-dots mod tests (`*.test.tsx`) run with
  `claude plugin test .`, `claude plugin test mods/focus-show` and
  `claude plugin test mods/tool-dots`.

## Versioning

- CI bumps versions on pull requests: `.github/scripts/plugin-versions.mjs`
  pushes a `chore: bump plugin versions` commit that sets each touched
  plugin's `version` from main's (`feat` minor, others patch, `!` major) and
  adds or renames its `CHANGELOG.md` section. Write the changelog notes in the
  PR if you want your own wording; CI keeps them. A PR from a fork bumps by
  hand: run the script with `--check` to see the expected versions.
- Without CI (a direct push), bump `version` in `.claude-plugin/plugin.json`
  (SemVer) in its own `chore:` commit together with a new `## <version>`
  section at the top of `CHANGELOG.md`.
- `mods/focus-show` is a separate plugin with its own `version` in
  `mods/focus-show/.claude-plugin/plugin.json`. Bump it whenever anything
  under `mods/focus-show` changes; `npm test` fails otherwise.
- `mods/tool-dots` is a separate plugin with its own `version` in
  `mods/tool-dots/.claude-plugin/plugin.json`. Bump it whenever anything
  under `mods/tool-dots` changes; `npm test` fails otherwise.
- `plugins/task-list` is a separate plugin with its own `version` in
  `plugins/task-list/.claude-plugin/plugin.json`. Bump it whenever anything
  under `plugins/task-list` changes; `npm test` fails otherwise.

## Language

Skill bodies, references, script output and test strings are Traditional
Chinese. Keep them that way; code identifiers, comments and commit messages
are English.
