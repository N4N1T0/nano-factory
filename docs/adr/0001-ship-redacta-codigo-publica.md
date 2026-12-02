# 0001. Ship: the agent drafts, the code publishes

Date: 2026-12-02. Status: accepted.

## Context

The `ship` step closes the pipeline: commit, push and opening the PR with the template and mentions. The initial design had an agent do all of it, at the user's request, so that the PR would be written with judgement.

An agent running git and `gh` can pick the wrong branch, push files that should not be there, forget `Closes #N` or open duplicate PRs. Those mistakes have effects outside the machine and are hard to undo.

## Decision

The `ship` agent only drafts: it writes `title` and `body` into `ship.json` from the template, `plan.md` and the diff. The pipeline code does the commit, the push (`--force-with-lease` on retries) and `gh pr create` (or updates the existing PR).

## Alternatives considered

- **Agent does everything:** maximum flexibility, but the effects on GitHub stop being deterministic and verifiable.
- **Everything in code, no agent:** the PR would lose a judged summary of what changed and why.

## Consequences

- The agent keeps its name (`ship`).
- `pr.js` takes on commit, push and opening the PR.
- The code can validate mentions and `Closes #N` before publishing.
