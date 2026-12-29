<div align="center">

<img src="docs/assets/header.jpg" alt="nano-factory: a small factory line that turns GitHub issues into pull requests" width="100%">

# nano-factory

**Label a GitHub issue, get a pull request.**

[![npm](https://img.shields.io/npm/v/nano-factory)](https://www.npmjs.com/package/nano-factory)
[![CI](https://github.com/N4N1T0/nano-factory/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/N4N1T0/nano-factory/actions/workflows/ci.yml)
[![Node](https://img.shields.io/node/v/nano-factory)](package.json)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)

[How it works](#how-it-works) · [Install](#install) · [Usage](#usage) · [Configuration](#configuration) · [Labels](#labels) · [Security](#security-and-limitations) · [Contributing](#contributing)

</div>

nano-factory is a minimal npm CLI that runs as a background daemon in your repository:

1. Every `poll_seconds` (60 by default) it looks for issues labelled `factory-ready`.
2. It runs a deterministic pipeline of steps on each one.
3. Steps that need judgement are carried out by AI agents you define, inside whichever harness you use (for example Claude Code).

> [!NOTE]
> **Early development.** Every command below is implemented and covered by the test suite (`npm test`). Only the `claude` harness is verified; `codex` and `custom` are not (see [Requirements](#requirements)). Open work is tracked under [#1](https://github.com/N4N1T0/nano-factory/issues/1). The full design is in [`docs/handoff-diseno.md`](docs/handoff-diseno.md) and the vocabulary in [`GLOSSARY.md`](GLOSSARY.md). The CLI's messages are in English.

## How it works

```mermaid
flowchart TD
    ready([factory-ready]) -->|"claim: remove ready,<br>add factory-in-progress"| wt["Worktree in .factory/work/issue-N<br>(branch factory/issue-N) + setup, e.g. npm ci"]
    wt --> triage
    triage -->|needs_info| info([comment + factory-needs-info])
    triage --> research
    research -->|plan.md| implement
    implement --> review
    review --> gates["gates (command)"]
    gates --> ship["ship (agent drafts)"]
    review -.->|fail: on_fail| implement
    gates -.->|fail: on_fail| implement
    ship --> pr["commit, push, PR (code)"]
    pr --> done([factory-review])
```

Any error ends in `factory-failed`, with a comment and the log.

- **State lives in GitHub labels.** No database.
- **GitHub via `gh`.** No tokens of its own: it inherits `gh auth login` or `GH_TOKEN`.
- **Rate limits.** A rate-limited `gh` call waits 60 s and runs again, up to 3 times. Other errors are not retried.
- **No `gh` tokens in executions.** Agents, `setup` and gates run without `GH_TOKEN`, `GITHUB_TOKEN` and their enterprise variants. A `setup` that needs one for private packages breaks: give it a credential under another variable name (e.g. `NODE_AUTH_TOKEN`) or in your `~/.npmrc`. Credentials stored by `gh auth login` stay reachable: this is not a sandbox.
- **No git hooks in the factory's git commands.** Projects that rely on them there break: move `pre-commit` checks to a gate and `post-checkout` steps to `setup`. Git LFS uploads in `pre-push`, so pushing a change to an LFS file fails.
- **One worktree per issue**, created from `origin/<base>`, with `setup` to install dependencies.
- **`agent` or `command` steps**, with `on_fail` to go back to an earlier step. At most 3 loop-backs per issue (`max_iterations`); after that, `factory-failed`.
- **Re-attempts.** A `read_only` step such as `review` that breaks without a verdict (the agent exits with an error or writes no valid `<step>.json`) runs again, up to 2 times, 30 s apart, without using a loop-back. After that, `factory-failed`.
- **needs-info:** once the author replies, put `factory-ready` back by hand.
- **Live output** prefixed with `#N [step]`; how much it shows is set under `output:`.
- **Commits as the `gh` user**, with their GitHub noreply address, so deploy integrations (e.g. Vercel) accept the author. No `user.name`/`user.email` needed on the machine.

## Requirements

- Node.js >= 20
- [`gh`](https://cli.github.com/), authenticated with push permission on the repo
- An agent harness: `claude` (supported), `codex` or a custom command (unverified)

## Install

```bash
npm i -g nano-factory
factory --version
factory update              # later: installs the latest published version globally
```

## Usage

```bash
factory init                # wizard: harness, repo, setup and gates (detected where possible); writes factory.yaml, agents, skills, PR template; creates labels
git add factory.yaml .gitignore .gitattributes .factory/pr-template.md .claude/ && git commit   # must be on the base branch
factory start               # preflight + background daemon
factory list                # running daemons in every repo
factory stop
```

| Command | What it does |
| --- | --- |
| `factory init` | Sets up the repo. |
| `factory start` / `factory stop` | Starts or stops the background daemon. |
| `factory list` | Lists running daemons across repos. |
| `factory run [--limit <N>]` | Runs the daemon in the foreground. |
| `factory <number> [--force]` | Runs one issue by hand. |
| `factory <number> --dry-run` | Shows what a run would do, without changing anything. |
| `factory labels [--dry-run]` | Creates any missing labels. |
| `factory retro [--dry-run]` | Opens a PR with improvements to agents, skills and PR template. |
| `factory cleanup [--dry-run]` | Removes worktrees and branches of merged PRs. |
| `factory usage [--issue <N>] [--since <date>] [--json]` | Prints usage totals: attempts, duration, tokens and estimated cost. |
| `factory update [--dry-run]` | Updates the global install. |
| `factory --version` / `-v` | Prints the installed version. |
| `factory help` | Prints the usage. |

### Command reference

<details>
<summary><code>factory init</code></summary>

```text
factory init [--harness claude|codex|custom] [--repo owner/repo] [--setup CMD,...] [--gates CMD,...] [--command TEMPLATE] [--agents DIR] [--skills DIR] [--yes] [--force]
```

Sets up the repo. Asks on stdin for whatever is not given as a flag, proposing detected values as defaults (see below). `--yes` / `-y` asks nothing and accepts every detected or default value. Without `--force` it does not overwrite existing files or `factory.yaml`. `--agents` only accepts the harness folder; `--command` only applies to `custom`.

</details>

<details>
<summary><code>factory start</code> / <code>factory stop</code></summary>

`start` runs the preflight, then starts the background daemon, which logs what it watches (`Watching owner/repo for issues labelled factory-ready every 60s.`). `stop` sends SIGTERM to it and removes the PID file. PID in `.factory/factory.pid`, log in `.factory/factory.log`. One daemon per clone: `start` refuses while one is alive.

</details>

<details>
<summary><code>factory list</code></summary>

Lists running daemons across repos: PID, repo, uptime and path. Works from any folder. Reads the index in `~/.factory/daemons/` and drops entries of dead daemons.

</details>

<details>
<summary><code>factory run [--limit &lt;N&gt;]</code></summary>

Daemon in the foreground: creates missing labels, moves orphaned issues to `factory-failed`, then polls every `poll_seconds`. With `--limit` it exits with 0 after `N` executions, whatever their outcome; the other ready issues keep their label.

</details>

<details>
<summary><code>factory &lt;number&gt; [--force]</code></summary>

Runs one issue by hand. `--force` retries one stuck in in-progress, starting from a clean branch, and also updates an open PR.

</details>

<details>
<summary><code>factory &lt;number&gt; --dry-run</code></summary>

Shows the plan, template, mentions and preflight without changing anything.

</details>

<details>
<summary><code>factory retro [--dry-run]</code></summary>

Has the retro agent look back over the finished executions since the last retro (at most `retro.every`) and opens a PR with the improvements it proposes to the agents, skills and PR template (never to their permissions). It refuses while a retro PR is open. `--dry-run` only lists the executions.

</details>

<details>
<summary><code>factory cleanup [--dry-run]</code></summary>

Removes worktrees and `factory/issue-N` and `factory/retro-*` branches (local and on origin) whose PR was merged at least `cleanup.after_hours` ago. Works even with `cleanup.enabled: false`.

</details>

<details>
<summary><code>factory usage [--issue &lt;N&gt;] [--since &lt;date&gt;] [--json]</code></summary>

Prints totals by agent, by step and overall from every `usage.jsonl` under `.factory/work/executions/` and `.factory/work/retros/`: attempts, duration, tokens and estimated cost. Values the harness did not report show as "not available". `--issue` keeps one issue, `--since` keeps attempts from that ISO date on, `--json` prints the same totals as JSON. Also lists the log file of each issue (`.factory/logs/issue-N.log`, appended on every run; each run ends with a one-line `#N summary:`).

</details>

<details>
<summary><code>factory update [--dry-run]</code></summary>

Updates the global install it runs from to the latest version on npm (`npm install -g --prefix <its prefix> nano-factory@latest`); does nothing if already on it. Running daemons keep the old version until restarted. `--dry-run` only shows what it would install.

</details>

Set `FACTORY_DEBUG=1` to see the full stack trace when a command fails.

<details>
<summary>What <code>factory init</code> detects</summary>

`factory init` detects what it can and says where each value came from. The repo comes from `gh repo view`, then the `origin` remote. In a Node project it reads the root `package.json` only (no workspaces): `setup` from the lockfile (`pnpm-lock.yaml`, then `yarn.lock`, then `package-lock.json`, giving `pnpm install --frozen-lockfile`, `yarn install --frozen-lockfile` or `npm ci`) and gates from the scripts `typecheck`, `check` (or `lint` when there is no `check`) and `test`, written for the detected package manager. `build` is never added, and nothing is invented: with no recognised script the prompt stays `[none]`. `--repo`, `--setup` and `--gates` win over detection, even when empty. A repo that already has `factory.yaml` is not detected or rewritten.

</details>

<details>
<summary>Preflight checks before starting</summary>

Before starting, the preflight checks `gh` authentication and push permission, that the base branch exists, the labels, and that the PR template, `.gitattributes` and agents are on the base branch. It also checks the reviewer mentions. A failed check stops `start`; a warning does not.

</details>

## Configuration

`factory.yaml` at the root of the repo:

```yaml
repo: owner/my-repo
base: main
poll_seconds: 60
harness: claude

pipeline:
  max_iterations: 3
  setup: ["npm ci"]
  steps:
    - { name: triage, agent: triage, needs_info: true }
    - { name: research, agent: research }
    - { name: implement, agent: implement }
    - { name: review, agent: review, on_fail: implement, read_only: true, scope: research }
    - { name: gates, command: ["npm test", "npm run lint"], on_fail: implement }
    - { name: ship, agent: ship, pr: true }

pr:
  template: .factory/pr-template.md
  draft: false
  reviewers: ["@claude", "@copilot"]   # or auto, or none

output:
  verbose: true      # false: only start and verdict per step, plus failures
  separator: false   # true: a line with the issue number and title at the start of each issue
```

Mentions are quoted: in YAML an unquoted value cannot start with `@`. Agents are defined as files in the harness's folder (e.g. `.claude/agents/`); the YAML only maps steps to agents. Full example in section 6 of the [design](docs/handoff-diseno.md).

<details>
<summary>Other keys</summary>

Other keys: `workdir` (default `.factory/work`); `harness_command` (the command template, required with `harness: custom`); `labels` (rename any of the five labels); `pipeline.step_timeout_minutes` (default 30) and per-step `timeout_minutes`; `cleanup` (see [Clean-up](#clean-up)); and `retro` (`enabled: false`, `every: 10`, `agent: retro` by default), the block of the retro: with `enabled: true` the daemon runs one between issues once `every` executions are pending; `factory retro` runs one by hand. `output` takes booleans only (`on`/`off` are rejected); artifacts keep the full agent stream whatever `verbose` says.

</details>

### Evidence on `pass`

An agent artifact (`review.json`, `implement.json`, ...) may carry `evidence`: a short list of what the agent verified (files read, commands run). The step log prints it next to the verdict: `#7 [review] pass (evidence: ran npm test; read src/a.js)`.

Add `require_evidence: true` to an `agent` step to make it mandatory. A `pass` with `evidence` missing or empty becomes a `fail` with reason `missing evidence`, goes back through `on_fail` and counts toward `max_iterations`. Without the flag, a `pass` without evidence is accepted as before.

### Unverified work

`implement.json` may carry `unverified`: what the agent could not check. The default `ship` agent lists each item under "How to test" in the PR as an unchecked box. Repos set up earlier keep their agent files: `factory init` does not overwrite them without `--force`.

## Clean-up

On success the worktree is deleted; the `factory/issue-N` branch stays on origin for the PR. On failure the worktree is kept so you can inspect it. Execution directories are never touched.

Branches and leftover worktrees of merged PRs are removed by the optional `cleanup:` block, off by default:

```yaml
cleanup:
  enabled: false          # true: the daemon runs it when idle
  worktrees: true
  local_branches: true    # removed with git branch -D, since squash merges make -d refuse
  remote_branches: true
  after_hours: 24         # only PRs merged at least this long ago
  interval_minutes: 60    # at most once per interval, the first time on start-up
```

It only touches `factory/issue-N` and `factory/retro-*` branches and their worktrees whose PR was merged. A PR closed without merging, a failed worktree or an issue whose lock is alive is left alone. Actions go to the daemon log or the command output, never to GitHub comments. `factory cleanup` runs one pass by hand, even with `enabled: false`; `--dry-run` only lists what it would remove.

## Labels

| Label | Meaning |
| --- | --- |
| `factory-ready` | Ready to be processed. |
| `factory-in-progress` | In progress. |
| `factory-needs-info` | Triage asked for more information. |
| `factory-review` | PR open, awaiting human review. |
| `factory-failed` | Error; see the comment and log. |

The names are set under `labels:` in `factory.yaml`; `factory labels` creates any that are missing.

## Development

```bash
npm install       # also installs the pre-commit hook
npm test
npm run check     # Biome lint and format check
```

The tests drive the `factory` binary as a subprocess with fake `gh` and `claude` and a local bare `origin`. See [`tests/README.md`](tests/README.md).

## Contributing

Contributions are welcome. Read [`CONTRIBUTING.md`](CONTRIBUTING.md) before opening a PR: it covers the design documents to read first, the ground rules (one dependency, GitHub only via `gh`, state only in labels), languages, tests and how a change is verified. Open tickets live under [#1](https://github.com/N4N1T0/nano-factory/issues/1).

Use the issue templates for bugs, feature requests and tickets.

> [!IMPORTANT]
> Report security problems privately, as described in [`SECURITY.md`](SECURITY.md).

## Security and limitations

> [!WARNING]
> Only a `factory-ready` added by someone with write permission counts (the triage and read roles do not). Even so, **the issue text reaches the agent**.

- If the daemon dies, on start-up it moves orphaned issues to `factory-failed`. Retry with `factory <number> --force`.
- One issue at a time. PR comments are not processed: after `factory-review`, iterate by hand.

Full list of risks and open work in sections 13 and 14 of the [design](docs/handoff-diseno.md).

---

<div align="center">
  <p>Made with ❤️ by Adrian "Nano" Alvarez</p>
  <p>⭐ Star this repo if you found it helpful!</p>
  <p>☕ <a href="https://buymeacoffee.com/n4n1t0">Buy me a coffee</a></p>
</div>
