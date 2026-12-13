// `test` for the files that `tests/run.mjs` launches in several parts: each process registers
// only its share. The tests of one file run one after another (`factory` is launched with
// `spawnSync`), so a long file sets the length of the whole suite unless it is split.
// With no `TEST_SHARD` (a file launched on its own) every test is registered.

import { test as nodeTest } from 'node:test';

const [part, parts] = (process.env.TEST_SHARD ?? '1/1').split('/').map(Number);
let registered = 0;

export function test(...args) {
  if (registered++ % parts === part - 1) return nodeTest(...args);
}
