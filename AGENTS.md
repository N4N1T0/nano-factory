# AGENTS.md

nano-factory: an npm CLI (`factory`) that runs as a daemon and takes GitHub issues labelled `factory-ready` through to a PR via a pipeline of steps (AI agents or commands). Language: Markdown documentation in British English; code, comments and CLI messages in English.

## Source of truth

[`docs/handoff-diseno.md`](docs/handoff-diseno.md) is the design. Read it before writing or changing code. Key sections:

- §2 decisions taken: respect them; to reopen one, ask the user.
- §5 pipeline ↔ agents contract: paths, `context.md`, `<step>.json` with `verdict`, and the `FACTORY_*` variables.
- §7.2 agent permissions: availability (`tools:`), permission (settings, `--allowedTools`) and mode; read it before changing what an agent may do.
- §9 package structure: each module in `src/` and its responsibility.
- §14 open work.

Vocabulary in [`GLOSSARY.md`](GLOSSARY.md). Work is split into tickets under #1.

If you change a design decision, update the handoff in the same change.

## Constraints

- **Minimal:** Node >= 20, ESM (`type: module`), `yaml` as the only runtime dependency; dev tooling (Biome, simple-git-hooks, lint-staged) in `devDependencies`. Ask before adding another of either.
- **GitHub only via the `gh` CLI.** No SDK and no token handling of our own.
- **State only in GitHub labels.** No database and no state files beyond `.factory/` (PID, log, locks, worktrees, execution artifacts) and the daemon index in `~/.factory/daemons/`.
- **Ship:** the agent only drafts the PR; commit, push and `gh pr create` are code. The user's decision. No review workflow in GitHub Actions.
- **Label and agent names:** ask the user before changing them.
- **Harnesses:** one adapter per CLI in `src/harnesses/` with `supports`, `dirs`, `permissions`, `command()` and `formatLine()`. Only `claude` counts as supported; mark `codex` and `custom` as unverified until tested.
- **Dry-run** never touches labels, worktrees or agents.

## Verification

`npm test` and `npm run check` (Biome) must pass; CI runs both on every PR. Tests go through a single seam, the `factory` process (see `tests/README.md`). The one exception is `tests/fake-gh.test.mjs`, which tests the `gh` fake's own contract (the doubles, not the product); product behaviour is still tested through `factory`.

External CLI flags (`claude --agent`, `--verbose`, `--output-format stream-json`, `codex exec` with stdin, `tools:` in frontmatter) are unconfirmed: check them with `--help` on the installed version before relying on them. The same goes for what `claude -p` may write (`.claude/` is denied): the fake `claude` in the tests enforces no permissions, so verify with the real CLI.

A change is done when `factory <number> --dry-run` passes against a test repo and, if it touches the pipeline, a real issue goes through the cycle to `factory-review` or the expected failure. The test repo is the private `N4N1T0/nano-factory-e2e-v2`.

## Agent skills

### Issue tracker

Issues live in GitHub Issues for `N4N1T0/nano-factory`, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`); separate from the daemon's `factory-*` labels. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
