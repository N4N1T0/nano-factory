# Tests

```bash
npm test
```

Runner nativo `node:test`, sin dependencias. Se ejecutan los archivos `*.test.mjs`.

## Una sola costura: el proceso `factory`

Los tests no importan módulos de `src/`. Lanzan `bin/factory.js` como subproceso dentro de un sandbox y comprueban solo lo que vería un usuario: salida, código de salida, llamadas a `gh` y estado de git.

```js
import { sandbox } from './helpers/sandbox.mjs';

test('...', (t) => {
  const sb = sandbox(t, {
    config: { repo: 'acme/widgets' },            // factory.yaml (objeto, texto o null)
    files: { '.factory/pr-template.md': '...' }, // commit inicial de la rama base
    issues: { 7: { title: 'Bug', body: '...' } },// issues del gh falso
    claude: { review: { verdict: 'fail' } },     // guion del claude falso
  });
  const r = sb.run(['7', '--dry-run']);          // { code, stdout, stderr }
  assert.deepEqual(sb.ghWrites(), []);
});
```

`sandbox(t, ...)` crea en un directorio temporal, que se borra al terminar el test:

- `origin.git`: repo bare que hace de `origin`, con la rama `main`.
- `repo/`: clon de trabajo con `factory.yaml` y `files` commiteados y subidos. Es el `cwd` de `factory`.
- `gh-state.json`: estado del `gh` falso.

Lo que devuelve:

| Miembro | Qué es |
| --- | --- |
| `run(args)` | Lanza `factory <args>` en `repo/`. |
| `git(...args)` | `git` en `repo/`. |
| `ghState()` / `ghCalls()` / `ghWrites()` | Estado del `gh` falso, todas sus llamadas o solo las que escriben en GitHub. |
| `claudeCalls()` | Invocaciones del `claude` falso: agente, argumentos, `cwd` y variables `FACTORY_*`. |
| `env` | Entorno con el que se lanza `factory`. |

## Dobles

`factory` resuelve los binarios externos con `FACTORY_<NOMBRE>_BIN` (p. ej. `FACTORY_GH_BIN`). Si apunta a un `.mjs`, lo ejecuta con Node. El sandbox apunta `gh` y `claude` a los dobles de `tests/fakes/`. Así funcionan también en Windows, donde `spawn` sin shell no ejecuta `.cmd`.

- **`fakes/gh.mjs`**: responde desde `gh-state.json` (`issues`, `user`) y registra cada llamada en `calls`. Un subcomando que no conoce falla con `fake gh: comando no soportado`: amplíalo cuando un ticket necesite uno nuevo.
- **`fakes/claude.mjs`**: sigue el guion por agente (`--agent`). Cada acción puede escribir `<artifact>.json` con un `verdict` en `FACTORY_RUN_DIR`, no escribirlo (`missing`), colgarse (`hang`), editar archivos del worktree (`edit`) o salir con un código (`exit`). Con una lista de acciones, cada invocación usa la siguiente y la última se repite. Formato completo en la cabecera del archivo.
