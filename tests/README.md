# Tests

```bash
npm test             # the whole suite, as CI runs it
npm run test:fast    # without run, init and usage: what the pre-commit hook runs
node --test tests/cli.test.mjs   # one file
```

Native `node:test` runner, no dependencies. `tests/run.mjs` runs the `*.test.mjs` files; flags it does not know are passed on to `node --test`.

## Speed

Most of the time goes into starting processes (`git`, `factory`, the fake `gh`), which is expensive on Windows. The first three points below follow from that; the last one is optional. `node scripts/time-tests.mjs` times the whole suite and each file, to check them again.

On an i5-12450H under some load, `npm test` took 321.8 s without the cached repos and the parts and 235.9 s with the cached repos (back to back), and between 98 s and 194 s with both (later runs: 98 s, 115 s, 194 s; the spread is load from other programs). The goal of #137 (under 30 s) is not met: the suite starts about 3,100 processes (1,500 `node`, 1,100 of them the fake `gh`, and 1,600 `git`), and starting them alone takes about 40 s on that machine.

### Template sandbox

`tests/run.mjs` creates one folder per run, `<temp>/factory-tests/run-*`, and builds in it a template: a bare `origin.git` and a `repo/` with an initial commit pushed. Each sandbox is a copy of the template, with the remote pointed at the copied origin, and replaces that commit with one holding its own `files` and config. That result is cached in the run's folder, by content: the next sandbox with the same `files` and config copies it without calling `git`. A test file launched on its own builds a template for its process.

The run's folder is deleted once, at the end. A test only stops the daemon it left running, so nothing is still writing when the folder goes. Killing a run (Ctrl+C) leaves its folder behind; it is safe to delete.

### Files split in parts

The tests of one file run one after another, because `sb.run` uses `spawnSync`, so the longest file used to set the length of the suite. `tests/run.mjs` launches the files listed in its `SHARDS` several times, and `test` from `helpers/shard.mjs` registers only that process's share. A file listed there must import `test` from the helper (the runner checks that import), and must declare its tests with plain `test()`: the helper has no `test.skip`, and `describe` or hooks from `node:test` would run in every part (nothing checks this). Launched on its own, `node --test tests/run.test.mjs` runs all its tests.

### Concurrency

The `test` script sets `--test-concurrency=12`, the fastest of 4, 6 and 12 on an i5-12450H (12 threads): 279.6 s, 294.2 s and 254.0 s, one run each. The default (11 here) had measured 216.6 s, so the flag has no proven effect: the differences are within the noise of a laptop. Measure again before changing it.

### `test:fast`

It skips `run`, `init` and `usage`, the three files with the most sandboxes and the three slowest run alone (204.6 s, 84.7 s and 73.8 s in the latest timing; the next one, `config`, takes 67.8 s). CI runs the full `npm test`, so run it too before pushing a change that those files cover.

It takes about 40 s on the same machine. The hook is installed by `npm install` (or `npx simple-git-hooks` after editing it). The runner drops the `GIT_*` variables git sets for hooks, so the sandboxes never write to this repo.

### Windows Defender exclusion

Real-time scanning inspects every file and process the tests create. To exclude the folder the sandboxes live in, run once in PowerShell as administrator:

```powershell
Add-MpPreference -ExclusionPath "$env:TEMP\factory-tests"
```

To undo it, use `Remove-MpPreference` with the same path. The repo never changes this for you, and its effect on the timings has not been measured.

## One seam: the `factory` process

The tests do not import modules from `src/`. They launch `bin/factory.js` as a subprocess inside a sandbox and check only what a user would see: output, exit code, calls to `gh` and git state.

```js
import { sandbox } from './helpers/sandbox.mjs';

test('...', (t) => {
  const sb = sandbox(t, {
    config: { repo: 'acme/widgets' },            // factory.yaml (object, text or null)
    files: { '.factory/pr-template.md': '...' }, // initial commit on the base branch
    issues: { 7: { title: 'Bug', body: '...' } },// issues served by the fake gh
    claude: { review: { verdict: 'fail' } },     // script for the fake claude
  });
  const r = sb.run(['7', '--dry-run']);          // { code, stdout, stderr }
  assert.deepEqual(sb.ghWrites(), []);
});
```

`sandbox(t, ...)` creates, in a directory of its own inside the run's folder:

- `origin.git`: a bare repo acting as `origin`, with a `main` branch.
- `repo/`: a working clone with `factory.yaml` and `files` committed and pushed. It is the `cwd` for `factory`.
- `gh-state.json`: the fake `gh`'s state.

What it returns:

| Member | What it is |
| --- | --- |
| `run(args)` | Runs `factory <args>` in `repo/`. |
| `git(...args)` | `git` in `repo/`. |
| `ghState()` / `ghCalls()` / `ghWrites()` | The fake `gh`'s state, all its calls, or only the calls that write to GitHub. |
| `claudeCalls()` | Invocations of the fake `claude`: agent, arguments, `cwd` and `FACTORY_*` variables. |
| `npmCalls()` | Arguments of each invocation of the fake `npm`. |
| `env` | The environment `factory` is launched with. |

## Fakes

`factory` resolves external binaries through `FACTORY_<NAME>_BIN` (e.g. `FACTORY_GH_BIN`). If it points to a `.mjs` file, it runs it with Node. The sandbox points `gh`, `claude`, `codex` and `npm` at the fakes in `tests/fakes/`. This also works on Windows, where `spawn` without a shell cannot run `.cmd` files. The sandbox also sets `FACTORY_REATTEMPT_WAIT_MS=0`, so a Re-attempt does not sleep.

- **`fakes/gh.mjs`**: answers from `gh-state.json` (`issues`, `user`) and records every call in `calls` (and, in `callTokens`, the `gh` token variables each one received). An issue's `labeledBy` is who added its labels (default: the user); `events` replaces that with an explicit history. `roles` gives a login its repository role (a collaborator without one has `write`), answered by `collaborators/{login}/permission`. The events come one page at a time unless the call passes `--paginate`. `failOnce` (`{ "issue edit": "<stderr>" }`) makes that subcommand fail once with exit 1, as a transient GitHub error would. `rateLimit` (`{ "issue view": 2 }`) fails that subcommand with a rate-limit error that many times, without running it; `reviewersRateLimited` makes `pr create --reviewer` create the PR, print its URL and then fail with one. Tests set `FACTORY_GH_RETRY_WAIT_MS` to `0` on `env` so the retries do not sleep. A subcommand outside the snapshot fails with `fake gh: subcommand outside the contract`: add it to `regenerate-gh.mjs` and regenerate when a ticket needs a new one.
  - It validates every call against `fixtures/gh-2.106.0.json`, the snapshot of the real `gh` 2.106.0 (flags, whether each takes a value, `--json` fields). A flag or field the real CLI does not admit fails with `unknown flag: --X` or `Unknown JSON field`, exit 1, so `pr create --json` or `pr edit --reviewer` fail the suite. A value that starts with `-` is not read as a flag when the flag before it takes a value.
  - The snapshot is regenerated by hand with `node tests/fixtures/regenerate-gh.mjs` after changing the `gh` version or the flags `src/` uses. It is not run by `npm test` or CI, since it depends on the installed `gh`.
  - `fake-gh.test.mjs` tests the fake's validation directly (it is the fake, not the factory), so it is the one exception to the single seam.
- **`fakes/claude.mjs`**: follows the script per agent (`--agent`). Each action can write `<artifact>.json` with a `verdict` into `FACTORY_RUN_DIR`, skip writing it (`missing`), hang (`hang`), edit files in the worktree (`edit`) or in the run directory (`output`), kill the factory (`killFactory`) or exit with a code (`exit`). With a list of actions, each invocation takes the next one and the last one repeats. It logs the `FACTORY_*` and `*_TOKEN` variables it receives. Full format in the file's header.
- **`fakes/npm.mjs`**: `view` prints `FAKE_NPM_LATEST` (set it on `env`); `install` exits with `FAKE_NPM_INSTALL_EXIT` (default 0). Any other subcommand fails. No contract snapshot: `factory update` uses only these two.
