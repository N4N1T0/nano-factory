# Glosario

## Pipeline

**Pipeline**: secuencia ordenada de pasos que lleva un issue desde `factory-ready` hasta una PR.

**Paso**: unidad del pipeline con nombre propio. Es de tipo `agent` o `command`.
_Evitar_: etapa, fase.

**Paso agent**: paso que delega el juicio en un agente de IA.

**Paso command**: paso que ejecuta comandos de shell y pasa o falla según su código de salida.
_Evitar_: paso run.

**Setup**: comandos que preparan el worktree antes del primer paso. No es un paso.

**Agente**: definición de un asistente de IA en la carpeta del harness. Varios pasos pueden usar el mismo agente.

**Harness**: CLI que ejecuta agentes (claude, codex, custom).

**Veredicto**: resultado que un paso agent declara: `pass`, `fail` o `needs_info`.

**Vuelta**: regreso a un paso anterior por `on_fail`. Se cuentan por issue, no por paso.
_Evitar_: iteración, reintento.

## Ejecución

**Claim**: paso de `factory-ready` a `factory-in-progress` que marca un issue como tomado por la factory.

**Issue huérfano**: issue en `factory-in-progress` cuya ejecución ya no está viva.

**Ejecución**: un intento completo del pipeline sobre un issue, desde el claim hasta un label final. Un `--force` inicia una ejecución nueva.
_Evitar_: run.

**Artefacto**: archivo que produce un paso dentro del directorio de la ejecución.

**Reintento**: ejecución nueva sobre un issue que ya tuvo una, empezando desde cero.

## Revisión

**Review (paso)**: paso agent que compara el diff con el plan y el issue.

**PR en revisión**: estado del issue con PR abierta esperando a un humano (label `factory-review`).
_Evitar_: review, a secas.
