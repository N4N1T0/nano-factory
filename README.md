# nano-factory

Paquete npm mínimo que convierte issues de GitHub en pull requests. Se instala en un repositorio y corre en segundo plano como daemon: cada 60 segundos busca issues con el label `factory-ready` y ejecuta sobre cada uno un pipeline determinista de pasos. Los pasos que requieren juicio los hacen agentes de IA que tú defines, dentro del harness que uses (por ejemplo Claude Code).

> **Estado:** fase de diseño, sin código. El diseño completo está en [`docs/handoff-diseno.md`](docs/handoff-diseno.md) y el vocabulario en [`GLOSSARY.md`](GLOSSARY.md).

## Cómo funciona

```
factory-ready
   │  claim: quita ready y añade factory-in-progress
   ▼
factory-in-progress ──► worktree en .factory/work/issue-N (rama factory/issue-N)
   │                       + setup (p. ej. npm ci)
   ├─ triage ── needs_info ──► comentario + factory-needs-info (fin)
   ├─ research ──► plan.md
   ├─ implement ◄────────────┐ on_fail
   ├─ review ─── fail ───────┤
   ├─ gates (command) ─ fail ┤
   └─ ship (agente redacta) ──► commit, push, PR (código)
   ▼
factory-review (éxito)  |  factory-failed (error, con comentario y log)
```

- **Estado en labels de GitHub.** Sin base de datos.
- **GitHub vía `gh`.** Sin tokens propios: hereda `gh auth login` o `GH_TOKEN`.
- **Un worktree por issue**, creado desde `origin/<base>`, con `setup` para instalar dependencias.
- **Pasos `agent` o `command`**, con `on_fail` para volver a un paso anterior. Máximo 3 vueltas por issue (`max_iterations`); después, `factory-failed`.
- **needs-info:** cuando el autor responde, vuelve a poner `factory-ready` a mano.
- **Salida en vivo** con prefijo `#N [paso]`.

## Requisitos

- Node.js >= 20
- [`gh`](https://cli.github.com/) autenticado con permiso de push en el repo
- Un harness de agentes: `claude` (soportado), `codex` o un comando propio (sin verificar)

## Uso

```bash
factory init                # wizard: harness, repo, gates; copia agentes, plantilla de PR y crea labels
git add factory.yaml .gitignore .factory/pr-template.md .claude/ && git commit   # deben estar en la rama base
factory start               # preflight + daemon en segundo plano
factory stop
```

| Comando | Qué hace |
| --- | --- |
| `factory init [--harness claude] [--repo owner/repo] [--agents DIR] [--skills DIR] [--force]` | Configura el repo. |
| `factory start` / `factory stop` | Arranca (tras preflight) o detiene el daemon. PID en `.factory/factory.pid`, log en `.factory/factory.log`. |
| `factory run` | Daemon en primer plano. |
| `factory <número> [--force]` | Ejecuta un issue a mano. `--force` reintenta uno atascado en in-progress y empieza desde una rama limpia. |
| `factory <número> --dry-run` | Muestra plan, plantilla, menciones y preflight sin cambiar nada. |
| `factory labels [--dry-run]` | Crea los labels que falten. |

## Configuración

`factory.yaml` en la raíz del repo:

```yaml
repo: owner/mi-repo
base: main
poll_seconds: 60
harness: claude

pipeline:
  max_iterations: 3
  setup: ["npm ci"]
  steps:
    - { name: triage, agent: triage }
    - { name: research, agent: research }
    - { name: implement, agent: implement }
    - { name: review, agent: review, on_fail: implement }
    - { name: gates, command: ["npm test", "npm run lint"], on_fail: implement }
    - { name: ship, agent: ship, pr: true }

pr:
  template: .factory/pr-template.md
  draft: false
  reviewers: ["@claude", "@copilot"]   # o auto, o none
```

Las menciones van entre comillas: en YAML un valor sin comillas no puede empezar por `@`. Los agentes se definen como archivos en la carpeta del harness (p. ej. `.claude/agents/`); el YAML solo mapea pasos a agentes. Ejemplo completo en la sección 6 del [diseño](docs/handoff-diseno.md).

## Labels

| Label | Significado |
| --- | --- |
| `factory-ready` | Listo para procesar. |
| `factory-in-progress` | En curso. |
| `factory-needs-info` | Triage pidió más información. |
| `factory-review` | PR abierta, pendiente de revisión humana. |
| `factory-failed` | Error; ver comentario y log. |

## Seguridad y limitaciones

- Solo cuenta un `factory-ready` puesto por alguien con permiso de escritura. Aun así, el texto del issue llega al agente.
- Si el daemon cae, al arrancar pasa los issues huérfanos a `factory-failed`. Reintenta con `factory <número> --force`.
- Un issue a la vez. Los comentarios en la PR no se procesan: tras `factory-review`, itera a mano.

Lista completa de riesgos y pendientes en las secciones 13 y 14 del [diseño](docs/handoff-diseno.md).
