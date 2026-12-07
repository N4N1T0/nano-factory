// Resolution of external binaries (gh, claude, ...).
//
// By default the binary is launched by its name, looked up in PATH.
// FACTORY_<NAME>_BIN replaces it with another path; if the path is a
// .js/.mjs/.cjs script, it runs with the current Node. This way the tests use
// doubles written in Node, also on Windows, where spawn without a shell does not run .cmd.

export function binCommand(name, args) {
  const override = process.env[`FACTORY_${name.toUpperCase()}_BIN`];
  if (!override) return { cmd: name, args };
  if (/\.[cm]?js$/.test(override)) return { cmd: process.execPath, args: [override, ...args] };
  return { cmd: override, args };
}
