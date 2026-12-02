# 0001. Ship: el agente redacta, el código publica

Fecha: 2026-12-02. Estado: aceptada.

## Contexto

El paso `ship` cierra el pipeline: commit, push y apertura de la PR con la plantilla y las menciones. El diseño inicial lo hacía todo un agente, por decisión del usuario, para que la PR se escribiera con criterio.

Un agente que ejecuta git y `gh` puede equivocarse de rama, subir archivos que no tocan, olvidar `Closes #N` o crear PR duplicadas. Esos errores tienen efectos fuera de la máquina y son difíciles de deshacer.

## Decisión

El agente `ship` solo redacta: escribe `title` y `body` en `ship.json` a partir de la plantilla, `plan.md` y el diff. El código del pipeline hace el commit, el push (`--force-with-lease` en reintentos) y `gh pr create` (o actualiza la PR existente).

## Alternativas descartadas

- **Agente completo:** máxima flexibilidad, pero los efectos sobre GitHub dejan de ser deterministas y verificables.
- **Todo en código, sin agente:** la PR perdería el resumen con criterio de lo cambiado y por qué.

## Consecuencias

- El nombre del agente se mantiene (`ship`).
- `pr.js` asume commit, push y apertura de PR.
- Las menciones y `Closes #N` los puede validar el código antes de publicar.
