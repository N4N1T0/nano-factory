# Tests

```bash
npm test
```

Native `node:test` runner, no dependencies. Runs the `*.test.mjs` files.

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

`sandbox(t, ...)` creates, in a temporary directory that is deleted when the test ends:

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
| `env` | The environment `factory` is launched with. |

## Fakes

`factory` resolves external binaries through `FACTORY_<NAME>_BIN` (e.g. `FACTORY_GH_BIN`). If it points to a `.mjs` file, it runs it with Node. The sandbox points `gh` and `claude` at the fakes in `tests/fakes/`. This also works on Windows, where `spawn` without a shell cannot run `.cmd` files.

- **`fakes/gh.mjs`**: answers from `gh-state.json` (`issues`, `user`) and records every call in `calls`. An unknown subcommand fails with `fake gh: comando no soportado`: extend it when a ticket needs a new one.
- **`fakes/claude.mjs`**: follows the script per agent (`--agent`). Each action can write `<artifact>.json` with a `verdict` into `FACTORY_RUN_DIR`, skip writing it (`missing`), hang (`hang`), edit files in the worktree (`edit`) or exit with a code (`exit`). With a list of actions, each invocation takes the next one and the last one repeats. Full format in the file's header.
