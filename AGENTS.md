# AGENTS.md

nano-factory: CLI npm (`factory`) que corre como daemon y lleva issues de GitHub con label `factory-ready` a una PR mediante un pipeline de pasos (agentes de IA o comandos). Aún no hay código: se escribe desde cero siguiendo el diseño. Idioma del proyecto: español (código, comentarios, docs, mensajes de CLI).

## Fuente de verdad

[`docs/handoff-diseno.md`](docs/handoff-diseno.md) es el diseño. Léelo antes de escribir o cambiar código. Secciones clave:

- §2 decisiones tomadas: respétalas; para reabrir una, pregunta al usuario.
- §5 contrato pipeline ↔ agentes: rutas, `context.md`, `<paso>.json` con `verdict` y variables `FACTORY_*`.

Vocabulario en [`GLOSSARY.md`](GLOSSARY.md).
- §9 estructura del paquete: cada módulo de `src/` y su responsabilidad.
- §14 pendientes: trabajo abierto.

Si cambias una decisión de diseño, actualiza el handoff en el mismo cambio.

## Restricciones

- **Mínimo:** Node >= 20, ESM (`type: module`), única dependencia `yaml`. Para añadir otra, pregunta.- **GitHub solo vía CLI `gh`.** Sin SDK ni gestión de tokens propia.
- **Estado solo en labels de GitHub.** Sin base de datos ni ficheros de estado más allá de `.factory/` (PID, log, worktrees, artefactos de run).
- **Ship:** el agente solo redacta la PR; commit, push y `gh pr create` son código. Decisión del usuario. Sin workflow de revisión en GitHub Actions.
- **Nombres de labels y de agentes:** pregunta al usuario antes de cambiarlos.
- **Harnesses:** un adaptador por CLI en `src/harnesses/` con `supports`, `dirs`, `permissions`, `command()` y `formatLine()`. Solo `claude` se considera soportado; marca `codex` y `custom` como sin verificar hasta probarlos.
- **Dry-run** nunca toca labels, worktrees ni agentes.

## Verificación

Flags de CLIs externos (`claude --agent`, `--verbose`, `--output-format stream-json`, `codex exec` con stdin, `tools:` en frontmatter) están sin confirmar: compruébalos con `--help` de la versión instalada antes de depender de ellos.

Un cambio está terminado cuando `factory <número> --dry-run` pasa contra un repo de prueba y, si toca el pipeline, un issue real recorre el ciclo hasta `factory-review` o el fallo esperado.

