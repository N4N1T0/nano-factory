## What changes

<!-- One or two sentences. Use the glossary's vocabulary. -->

Closes #

## Why

<!-- The problem or ticket this solves. Link the parent ticket if there is one. -->

## Key changes

-

## Verification

- [ ] `npm test` and `npm run check` pass
- [ ] `factory <number> --dry-run` passes against a test repo
- [ ] A real issue goes through the cycle to `factory-review` or the expected failure (only if the pipeline changed)
- [ ] External CLI flags used were checked with `--help` (versions: )

## Checklist

- [ ] No new dependencies beyond `yaml` (or agreed in an issue)
- [ ] GitHub access only through `gh`
- [ ] No state outside GitHub labels and `.factory/`
- [ ] Design decisions changed? `docs/handoff-diseno.md` updated in this PR
- [ ] README, `GLOSSARY.md` or `tests/README.md` updated if behaviour or vocabulary changed
- [ ] Code, comments and CLI messages in Spanish; Markdown in British English
