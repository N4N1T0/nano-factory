// Resolución de binarios externos (gh, claude, ...).
//
// Por defecto se lanza el binario por su nombre, buscado en el PATH.
// FACTORY_<NOMBRE>_BIN lo sustituye por otra ruta; si la ruta es un script
// .js/.mjs/.cjs, se ejecuta con el Node actual. Así los tests usan dobles
// escritos en Node también en Windows, donde spawn sin shell no ejecuta .cmd.

export function binCommand(name, args) {
  const override = process.env[`FACTORY_${name.toUpperCase()}_BIN`];
  if (!override) return { cmd: name, args };
  if (/\.[cm]?js$/.test(override)) return { cmd: process.execPath, args: [override, ...args] };
  return { cmd: override, args };
}
