# Glossary

## Pipeline

**Pipeline**: the ordered sequence of steps that takes an issue from `factory-ready` to a PR.

**Step**: a named unit of the pipeline. Either an `agent` step or a `command` step.
_Avoid_: stage, phase.

**Agent step**: a step that hands judgement to an AI agent.

**Command step**: a step that runs shell commands and passes or fails on their exit code.
_Avoid_: run step.

**Setup**: commands that prepare the worktree before the first step. Not a step.

**Gate**: the commands of the command step that must pass before the PR is opened. A failure loops back to `implement`.

**Detection**: the values of `repo`, `setup` and `gates` that `factory init` infers from the repo and offers as defaults. Never imposed: a flag or an answer overrides them, and an unrecognised repo yields none.
_Avoid_: autoconfig, guess.

**Agent**: the definition of an AI assistant in the harness's folder. Several steps may use the same agent.

**Harness**: the CLI that runs agents (claude, codex, custom).

**Verdict**: the outcome an agent step declares: `pass`, `fail` or `needs_info`.

**Loop-back**: a return to an earlier step through `on_fail`. Counted per issue, not per step.
_Avoid_: iteration, retry.

## Execution

**Daemon**: the background process `factory start` launches for one clone of a repo. It watches `factory-ready` and processes issues one at a time. At most one per clone.
_Avoid_: run, worker.

**Write permission**: the `admin` or `write` permission level on the repo, which the maintain role includes. Only a `factory-ready` added with it is processed. Being a collaborator is not enough: the triage and read roles lack it.

**Claim**: the move from `factory-ready` to `factory-in-progress` that marks an issue as taken by the factory.

**Orphaned issue**: an issue in `factory-in-progress` whose execution is no longer alive.

**Execution**: one complete attempt of the pipeline on an issue, from the claim to a final label. A `--force` starts a new execution.
_Avoid_: run.

**Artifact**: a file a step produces inside the execution directory.

**Execution log**: what the factory prints while an execution runs, to the terminal or to the daemon log. Distinct from artifacts, which keep the full agent stream.
_Avoid_: run output, run log.

**Retry**: a new execution on an issue that already had one, starting from scratch.

**Re-attempt**: running the same step again, within one execution, because the attempt broke before giving a verdict. Not a loop-back.
_Avoid_: retry.

**Protected path**: a file or folder no agent may change in an execution, because it governs how the factory or CI behaves.

**Clean-up**: removing the worktree and branches of an execution or a retro whose PR has merged. Only merged PRs qualify.
_Avoid_: purge, prune.

**Commit identity**: the GitHub account the factory's commits are attributed to. The same account that opens the PR.
_Avoid_: signature, factory user.

## Review

**Review (step)**: the agent step that compares the diff with the plan and the issue.

**Scope**: the files an issue may touch, listed by research in `files` of `research.json`. The review step fails if the diff leaves it.
_Avoid_: allow list, whitelist.

**PR under review**: the state of an issue whose PR is open and waiting for a human (label `factory-review`).
_Avoid_: review, on its own.

## Retro

**Retro**: an agent's look back over finished executions that proposes, as a PR, improvements to the factory's configuration in that repo. Not a step: it belongs to no issue.
_Avoid_: retrospective, post-mortem.

## Usage

**Usage record**: the line that records one attempt of a step: its verdict, duration and, when the harness reports them, tokens and cost. Every attempt gets one, so a loop-back adds one.
_Avoid_: log, stream.
