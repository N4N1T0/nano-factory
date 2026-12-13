# Contributing to nano-factory

Thanks for helping. nano-factory is small on purpose, so most of this guide is about keeping it that way.

## Before you start

Read these first:

- [`docs/handoff-diseno.md`](docs/handoff-diseno.md): the design. §2 lists decisions already taken, §5 the pipeline ↔ agents contract, §9 the package structure and §14 the open work.
- [`GLOSSARY.md`](GLOSSARY.md): the vocabulary (step, execution, loop-back, verdict, claim, orphaned issue). Use these words in code, issues and PRs.
- [`docs/adr/`](docs/adr/): architecture decision records.
- [`AGENTS.md`](AGENTS.md): the rules AI agents follow in this repo. They apply to humans too.

Work is split into tickets under [#1](https://github.com/N4N1T0/nano-factory/issues/1). Pick an open ticket or open an issue before writing code for anything non-trivial, so we can agree on the approach first.

## Ground rules

- **Minimal.** Node >= 20, ESM, `yaml` as the only runtime dependency. Dev tooling (Biome, simple-git-hooks, lint-staged) lives in `devDependencies`. Ask in an issue before adding another of either.
- **GitHub only via the `gh` CLI.** No SDK and no token handling of our own.
- **State only in GitHub labels.** Nothing on disk beyond `.factory/` and the daemon index in `~/.factory/daemons/`.
- **Ship:** the agent drafts the PR; commit, push and `gh pr create` are code ([ADR 0001](docs/adr/0001-ship-redacta-codigo-publica.md)).
- **Design decisions in §2 are closed.** To reopen one, open an issue explaining why. If your change alters a design decision, update the handoff in the same PR.
- **Label and agent names** do not change without the maintainer's agreement.
- **Dry-run** never touches labels, worktrees or agents.

## Languages

| What | Language |
| --- | --- |
| Markdown documentation | British English |
| Code, comments and CLI messages | English |
| Issues and PRs | English |

## Development setup

```bash
git clone https://github.com/N4N1T0/nano-factory.git
cd nano-factory
npm install   # also installs the pre-commit hook
npm test
```

You need Node.js >= 20 and git. `gh` and `claude` are only needed for manual verification against a real repo; the tests use fakes.

## Lint and format

[Biome](https://biomejs.dev/) lints and formats JavaScript and JSON (Markdown is left alone). Style: two spaces, single quotes, semicolons, trailing commas, 100 columns. Settings are in `biome.json` and `.editorconfig`.

| Script | What it does |
| --- | --- |
| `npm run check` | Lint and format check, as CI runs it. |
| `npm run check:fix` | Applies safe fixes and formats. |
| `npm run lint` | Lint only. |
| `npm run format` | Format only. |

`npm install` sets up a pre-commit hook (simple-git-hooks + lint-staged) that runs `biome check --write` on staged files and then `npm run test:fast` on the working tree, and a commit-msg hook that rejects mojibake (see [Branches and commits](#branches-and-commits)). If a hook is missing, run `npx simple-git-hooks`. To skip the hooks for one commit, use `SKIP_SIMPLE_GIT_HOOKS=1 git commit`.

## Tests

The tests drive the `factory` binary as a subprocess with fake `gh` and `claude` and a local bare `origin`. They never import modules from `src/`. See [`tests/README.md`](tests/README.md) for the sandbox helper and the fakes.

- Every behaviour change comes with a test that goes through the `factory` process. The exception is `tests/commit-msg.test.mjs`, which runs the commit-msg hook script (`scripts/check-mojibake.mjs`) directly, because the hook is not `factory`.
- If a ticket needs a `gh` subcommand the fake does not support, extend `tests/fakes/gh.mjs` and add it to the snapshot in `tests/fixtures/regenerar-gh.mjs` (the fake rejects any flag the snapshot does not list).
- `npm test` must pass on your machine before you open a PR.

External CLI flags are confirmed against the installed versions in [`docs/handoff-diseno.md` §7.1](docs/handoff-diseno.md) (`claude` 2.1.334). `codex exec` with stdin is not installed on the machine, so it stays unverified. Check any flag with `--help` on the installed version before relying on it, and note the version in the PR.

## Verification

A change is done when:

1. `npm test` and `npm run check` pass. CI runs both on every PR, with the tests on Ubuntu, Windows and macOS.
2. `factory <number> --dry-run` passes against a test repo.
3. If it touches the pipeline, a real issue goes through the cycle to `factory-review` or the expected failure.

Say in the PR which of these you ran.

## Branches and commits

- Branch from `main`. Name it after the ticket, e.g. `ticket-3-preflight`.
- Do not use the `factory/` prefix: those branches belong to the daemon.
- Commit messages use [Conventional Commits](https://www.conventionalcommits.org/) prefixes: `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`.
- Keep each PR to one ticket. Small PRs get reviewed faster.
- Text with accents (ñ, ó, á…) must be passed to git from a file, with `git commit -F <file>` or `gh pr create --body-file <file>`, not as a command-line argument. Some shells corrupt it into mojibake: the UTF-8 bytes of `ñ` read as Latin-1 (two letters, the first an uppercase A with tilde).
- The commit-msg hook (`scripts/check-mojibake.mjs`) blocks a commit whose message has mojibake: Latin-1 pairs starting with an uppercase A or A-circumflex, `â€`, `ðŸ` or U+FFFD. It ignores Git's `#` comment lines and everything below the `>8` scissors line that `git commit -v` adds. If the hook blocks you, rewrite the message in a file and run `git commit -F <file>`. If a bad commit already exists, `git commit --amend -F <file>` fixes it; check the body as well as the subject.
- The hook only runs in clones where `npx simple-git-hooks` has run. It does not cover `--no-verify` or commits made on GitHub, so it is a local safeguard, not a guarantee.

## Pull requests

Open the PR against `main` and fill in the template. It asks for:

- What changes and why, with `Closes #N` for the ticket.
- How you verified it (see above).
- Whether the handoff, README or glossary needed updating.

## Reporting bugs and requesting features

Use the issue templates. For bugs, include the output of `factory <number> --dry-run`, the relevant part of `.factory/factory.log` and your versions of Node, `gh` and the harness. Remove tokens and private repo names before pasting.

Security problems go through [`SECURITY.md`](SECURITY.md), not public issues.

## Labels on this repo

nano-factory's own labels (`factory-ready`, `factory-in-progress` and so on) may be used on this repository to dogfood the tool. Only maintainers add `factory-ready`; please do not add it yourself.
