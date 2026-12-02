# Software Factory: handoff de diseño

Resumen de la conversación para que otro agente de IA pueda continuar el trabajo sin releerla. Fecha de referencia: 2 de diciembre de 2026. Idioma del proyecto: español.

## 1. Objetivo

Un paquete npm mínimo y minimalista que se instala en un repositorio de GitHub y se ejecuta en segundo plano como daemon. Cada 60 segundos busca issues con el label `factory-ready` y, para cada uno, ejecuta un pipeline determinista de pasos. Lo que varía entre proyectos se configura en un YAML. Los pasos que requieren juicio los hacen agentes de IA definidos por el usuario, dentro del harness que use (por ejemplo Claude Code).

## 2. Decisiones ya tomadas

| Tema | Decisión |
| --- | --- |
| Forma del paquete | CLI con comandos `init`, `start`, `stop`, `run`, `labels`, y `factory <número>` para ejecutar un issue a mano. |
| Daemon | Proceso en segundo plano lanzado con `spawn` + `detached`, PID en `.factory/factory.pid`, log en `.factory/factory.log`. Loop con `setInterval` y flag `busy` para no solapar ticks; procesa un issue por vez. |
| GitHub | Se usa el CLI `gh`, sin tokens propios. Hereda `gh auth login` o `GH_TOKEN`. |
| Estado | Máquina de estados con labels de GitHub. Sin base de datos. |
| Agentes | Se definen como archivos en la carpeta de agentes del harness (p. ej. `.claude/agents/`). Su configuración va en su frontmatter. El YAML solo mapea pasos a agentes. El comando que lanza cada agente lo genera el adaptador del harness; `factory.yaml` no tiene bloque `agents:`. |
| Pasos | Cada paso es `agent` (IA) o `command` (comandos de shell). Pueden tener `on_fail` para volver a un paso anterior. |
| Worktrees | Cada issue trabaja en un `git worktree` creado desde `origin/<base>`. Por eso los agentes, la plantilla de PR y `factory.yaml` deben estar commiteados en la rama base. Si la rama `factory/issue-N` o su worktree ya existen (reintento con `--force`), se borran y se empieza limpio. |
| Setup | `pipeline.setup` (lista de comandos, p. ej. `["npm ci"]`) se ejecuta en el worktree recién creado, antes del primer paso. Si falla, el issue termina en `factory-failed`. |
| Ejecuciones | Cada ejecución de un issue tiene su propio directorio `.factory/work/executions/<N>/<timestamp>/`. Las vueltas de `on_fail` sobrescriben los artefactos: solo queda el último. |
| max_iterations | Al agotarlo, el issue termina en `factory-failed` con un comentario que incluye el último `review.json` o `<paso>.log`. El worktree se conserva para depurar hasta el siguiente `--force`. |
| needs-info | No hay vuelta automática. Cuando el autor responde, un humano vuelve a poner `factory-ready`. Triage relee el issue con sus comentarios. |
| Permisos | Solo la lista allow/deny de `.claude/settings.json` generada por `init`. Nunca `--dangerously-skip-permissions`. |
| Salida | Streaming en vivo con prefijo `#N [paso]`. Para Claude se usa `--output-format stream-json` y un formateador que convierte los eventos en texto. |
| Ship | Reparto: el agente `ship` solo redacta título y cuerpo de la PR (con la plantilla) en `ship.json`; el código hace commit, push y `gh pr create`. Sustituye la decisión anterior de que el agente hiciera todo. |
| Recuperación | Al arrancar, el daemon pasa a `factory-failed` (con comentario) los issues en `factory-in-progress` sin lock vivo. Nunca los devuelve a `ready`, para evitar bucles. |
| Labels al arrancar | El daemon llama a `ensureLabels` al arrancar. La comparación de labels ignora mayúsculas. |
| Concurrencia | v1 procesa un issue a la vez. No hay opción `concurrency`. |
| Artefactos | El artefacto de un paso es siempre `<paso>.json`. Los nombres de paso deben ser únicos (validación en config). Sin campo `artifact`. |
| Limpieza | En éxito se borra el worktree local; la rama queda en el remoto y el directorio de ejecución se conserva. En fallo se conserva el worktree. |
| .gitignore | `init` añade `.factory/*` y `!.factory/pr-template.md`. |
| Comentarios en la PR | Fuera de v1. Tras `factory-review`, el humano itera a mano. |
| Plataformas | Windows, macOS y Linux. Los agentes se lanzan con `spawn` sin shell: `command()` devuelve `{ cmd, args }` y Node lee el prompt (argumento o stdin). Los pasos `command` y `setup` usan la shell del sistema. |
| Timeout | `pipeline.step_timeout_minutes` (30 por defecto), sobrescribible por paso con `timeout_minutes`. Al agotarse se mata el proceso y el paso cuenta como `fail`. |
| Fallo sin on_fail | Un paso que falla sin `on_fail` (o sin `<paso>.json`) termina en `factory-failed`. `needs_info` solo vale en triage; en otro paso equivale a `fail`. |
| PR ya abierta | El claim rechaza con comentario un issue con PR abierta de `factory/issue-N`. Con `--force` se hace `push --force-with-lease` y se actualiza esa PR en vez de crear otra. |
| Base fresca | `git fetch origin <base>` antes de crear cada worktree. |
| Review no edita | Agente con `tools:` de solo lectura (sin verificar) y, tras el paso, el pipeline compara `git status`: si cambió, el paso falla. |
| Quién marca ready | Antes del claim, el daemon comprueba que el actor del último evento `labeled` con `factory-ready` tiene permiso de escritura. Si no, quita el label y comenta. |
| Menciones en PR | Configurables en `pr.reviewers`: lista explícita, `auto` (detecta bots en `.github/workflows`) o `none`. Se validan con el formato `@usuario`. |
| No usar review de GitHub Actions | El usuario no quiere un workflow de revisión en Actions. La revisión la hace el paso `review` del agente y, opcionalmente, un bot mencionado en la PR. |
| Dry-run | Diseñado, sin implementar. No toca labels, ni worktree, ni ejecuta agentes. Muestra el plan, la plantilla, las menciones con su origen, el bloque de contexto de ship y ejecuta las comprobaciones. |

## 3. Ciclo de vida de un issue

```
factory-ready
   │  comprueba que quien puso el label tiene permiso de escritura
   │  claim: quita ready (si existe) y añade factory-in-progress
   ▼
factory-in-progress ──► worktree en .factory/work/issue-N (rama factory/issue-N)
   │                       + setup (p. ej. npm ci)
   ├─ triage ── needs_info ──► comentario + factory-needs-info (fin; un humano vuelve a poner ready)
   ├─ research ──► plan.md
   ├─ implement ◄────────────┐ on_fail (máx. max_iterations, luego failed)
   ├─ review ─── fail ───────┤
   ├─ gates (command) ─ fail ┤
   └─ ship (agente: redacta PR) ──► código: commit, push, gh pr create
   ▼
factory-review (éxito)  |  factory-failed (error, con comentario y log)
```

Si el proceso cae con un issue en `factory-in-progress`, el siguiente arranque del daemon lo pasa a `factory-failed` con un comentario. Se reintenta a mano con `factory <número> --force`.

## 4. Pipeline por defecto

| Paso | Tipo | Qué hace | Artefacto | Fallo |
| --- | --- | --- | --- | --- |
| triage | agente | Decide si el issue tiene información suficiente. | triage.json (pass / needs_info) | needs_info termina el flujo |
| research | agente | Busca contexto en el repo y escribe un plan. | plan.md, research.json | — |
| implement | agente | Implementa siguiendo el plan y corrige lo señalado. | implement.json | — |
| review | agente | Compara el diff con plan.md y el issue. No edita. | review.json (pass / fail) | vuelve a implement |
| gates | command | Ejecuta los comandos de `gates`, p. ej. npm test y npm run lint. | gates.log si falla | vuelve a implement |
| ship | agente + código (ver [ADR 0001](adr/0001-ship-redacta-codigo-publica.md)) | El agente redacta título y cuerpo con la plantilla y las menciones; el código hace commit, push y abre la PR. | ship.json (pass + título + cuerpo) | termina en failed |

**max_iterations** es 3 por defecto. Cuenta todas las vueltas de on_fail del issue, no por paso. Al agotarlo, el issue termina en `factory-failed` (ver §2).

## 5. Contrato entre pipeline y agentes

- Cada ejecución tiene un directorio de artefactos: `.factory/work/executions/<N>/<timestamp>/`. Sus rutas absolutas llegan a los agentes en el contexto y en la variable `FACTORY_RUN_DIR`.
- Antes de cada paso se escribe `context.md` con: la ruta de artefactos, el issue (título, cuerpo y comentarios), los artefactos previos (`plan.md`, `review.json`, cualquier `*.log`) y, para el paso con `pr: true`, el bloque "Entrega de la PR".
- Cada agente escribe `<paso>.json` con un `verdict`: `pass`, `fail` o `needs_info`. Si el archivo no aparece, el paso falla.
- Los pasos `command` escriben `<paso>.log` solo si fallan, y lo borran si pasan.
- Variables de entorno: `FACTORY_ISSUE`, `FACTORY_RUN_DIR`, `FACTORY_BRANCH`, `FACTORY_PROMPT_FILE` (apunta al context.md del paso).
- El artefacto se llama como el paso, no como el agente. Los nombres de paso son únicos.
- El paso con `pr: true` escribe además `title` y `body` en su `<paso>.json`. El código usa esos campos para abrir la PR.

## 6. Ejemplo de factory.yaml

```
repo: owner/mi-repo
base: main
poll_seconds: 60
workdir: .factory/work
harness: claude

labels:
  ready: factory-ready
  in_progress: factory-in-progress
  needs_info: factory-needs-info
  review: factory-review
  failed: factory-failed

pipeline:
  max_iterations: 3
  step_timeout_minutes: 30
  setup: ["npm ci"]
  steps:
    - name: triage
      agent: triage
    - name: research
      agent: research
    - name: implement
      agent: implement
    - name: review
      agent: review
      on_fail: implement
    - name: gates
      command: ["npm test", "npm run lint"]
      on_fail: implement
    - name: ship
      agent: ship
      pr: true

pr:
  template: .factory/pr-template.md
  draft: false
  reviewers: ["@claude", "@copilot"]   # o auto, o none
```

No hay bloque `agents:`: el archivo de cada agente se busca en `dirs` del harness y el comando lo genera su adaptador (§7).

Las menciones deben ir entre comillas: en YAML, un valor sin comillas no puede empezar por `@`.

## 7. Harness (adaptadores)

Un archivo por CLI en `src/harnesses/`. Cada adaptador declara:

- `supports`: si tiene agentes y skills nativos.
- `dirs`: dónde van los agentes y las skills dentro del repo.
- `permissions`: archivo de permisos a generar (en Claude, `.claude/settings.json`).
- `command({ agentName, agentFile, promptFile })`: devuelve `{ cmd, args, stdin? }` para lanzar el agente con `spawn` sin shell.
- `formatLine(line)`: convierte la salida en texto legible para el streaming.

- **claude:** agentes y skills nativos. Comando `claude -p --verbose --output-format stream-json [--agent NOMBRE] <prompt>`, con el prompt leído por Node desde `context.md`. Permisos allow/deny en `.claude/settings.json`, sin `--dangerously-skip-permissions`. Verificar que en `-p` una herramienta denegada falla en vez de quedarse esperando.
- **codex:** sin agentes ni skills nativos. Node concatena el agente y el prompt y los pasa por stdin a `codex exec -`.
- **custom:** el usuario escribe la plantilla del comando durante `init`. Se ejecuta con shell, así que su portabilidad depende del usuario.

Verificar en la versión instalada: los flags `--agent`, `--verbose` y `--output-format stream-json` de `claude`, y la forma de `codex exec` con stdin. El formato de `tools:` en el frontmatter de los agentes también debe comprobarse.

## 8. Comandos de la CLI

| Comando | Qué hace |
| --- | --- |
| `factory init [--harness claude] [--repo owner/repo] [--agents DIR] [--skills DIR] [--force]` | Pregunta harness, repo, comandos de test y lint. Copia agentes (y skills si hay), genera permisos, escribe factory.yaml, copia la plantilla de PR a .factory/pr-template.md, añade `.factory/*` y `!.factory/pr-template.md` al `.gitignore` y crea los labels que falten. Al final indica qué commitear. |
| `factory start` | Ejecuta el preflight. Si falla, no arranca. Si pasa, lanza el daemon en segundo plano, que al arrancar asegura labels y recupera issues huérfanos. |
| `factory stop` | Envía SIGTERM al PID guardado y borra el archivo PID. |
| `factory run` | Daemon en primer plano. |
| `factory <número> [--force]` | Ejecuta el pipeline de un issue, sin requerir el label ready. Con `--force` reintenta si el issue está en in-progress; borra la rama y el worktree previos. |
| `factory <número> --dry-run` | Muestra el plan, la plantilla, las menciones y el bloque de ship, y ejecuta el preflight. No cambia nada. |
| `factory labels [--dry-run]` | Crea los labels configurados que no existan. No modifica los existentes. |

## 9. Estructura del paquete

```
factory/
├── package.json            (type: module, bin: factory, dependencia: yaml, node >= 20)
├── bin/factory.js          (CLI: switch de comandos)
├── src/
│   ├── config.js           (carga factory.yaml, DEFAULT_STEPS, DEFAULT_LABELS, validación)
│   ├── github.js           (wrapper de gh: gh(), getIssue() con comentarios, listReady(), labelActorCanWrite())
│   ├── lock.js             (lock por issue con PID y detección de locks huérfanos)
│   ├── run.js              (runIssue con lock, runManual por número)
│   ├── pipeline.js         (processIssue: worktree, bucle de pasos, on_fail, contexto, veredictos)
│   ├── stream.js           (spawn con salida en vivo y formateador por harness)
│   ├── daemon.js           (arranque: ensureLabels y recuperación; runLoop con setInterval y flag busy)
│   ├── pr.js               (validateReviewers, resolveReviewers, prContext, openPr: commit, push, gh pr create)
│   ├── doctor.js           (preflight y printChecks)
│   ├── labels.js           (LABEL_SPECS y ensureLabels)
│   ├── dry.js              (dryRun)
│   ├── init.js             (wizard de init)
│   ├── bin.js              (resuelve binarios externos; FACTORY_<NOMBRE>_BIN los sustituye)
│   └── harnesses/          (index.js, claude.js, codex.js, custom.js)
├── tests/                  (node:test; una costura: el proceso factory con gh y claude falsos y origin bare; ver tests/README.md)
└── templates/
    ├── agents/             (triage.md, research.md, implement.md, review.md, ship.md)
    └── pr-template.md
```

## 10. Plantilla de PR

Archivo `.factory/pr-template.md`, commiteado en la rama base. Secciones: "Qué cambia", "Por qué" (con `Closes #N`), "Cambios clave", "Cómo probar" (checklist de npm test y lint) y "Revisión" (menciones). El agente `ship` rellena los placeholders `<...>` con datos reales de plan.md y del diff, pone las menciones tal cual y devuelve título y cuerpo en `ship.json`. No hace commit, push ni PR.

El bloque "Entrega de la PR" que recibe ship incluye: issue, rama, base, ruta de la plantilla, draft y menciones.

## 11. Comprobaciones previas (doctor)

- gh autenticado (`gh api user`), y login mostrado.
- Acceso al repo y permiso de push.
- La rama base existe.
- Cada label configurado existe (aviso si falta, con sugerencia de `factory labels`).
- La plantilla de PR y los archivos de agentes existen en la rama base (fallo si no, porque el worktree no los verá).
- Cada mención existe como usuario y es colaborador del repo. Si no es usuario, avisa de que puede ser una app o bot a comprobar a mano.

Se ejecuta en `start` (aborta si hay fallos) y en `--dry-run` (marca código de salida 1 si hay fallos).

## 12. Labels

Por defecto: `factory-ready` (verde), `factory-in-progress` (amarillo), `factory-needs-info` (naranja), `factory-review` (azul), `factory-failed` (rojo). `ensureLabels` solo crea los que faltan, con color y descripción, y no toca los existentes.

## 13. Riesgos y limitaciones conocidas

- **Seguridad:** el daemon comprueba que quien pone `factory-ready` tiene permiso de escritura, pero el contenido del issue sigue llegando al agente: un colaborador puede inyectar instrucciones.
- **Harnesses no Claude:** el streaming muestra la salida tal cual, sin formateador. Codex y otros CLIs no se han verificado.
- **Menciones de apps:** `gh` no puede confirmar si una app está instalada en el repo. Esas menciones siempre salen como aviso.
- **Redacción de la PR por agente:** el texto puede ser inexacto. Conviene revisar los primeros resultados.

## 14. Pendiente

- Escribir el código desde cero (§9).
- Verificar los flags de Claude Code, el formato de `tools:` en los agentes y el comportamiento de `-p` con herramientas denegadas.
- Verificar Codex y otros harnesses antes de darlos por soportados.
- Probar el pipeline de extremo a extremo en un repo de prueba (crearlo con `gh repo create --private` tras confirmación del usuario).
- Fuera de v1: concurrencia > 1 (con log por issue) y reaccionar a comentarios en la PR.

## 15. Cómo continuar

El código se escribió en una conversación anterior pero no se conservó: el repo no contiene código. Hay que escribirlo desde cero. Para seguir, parte de la estructura de la sección 9, revisa las decisiones de la sección 2 y los pendientes de la sección 14, y pregunta al usuario antes de cambiar nombres de labels o de agentes.