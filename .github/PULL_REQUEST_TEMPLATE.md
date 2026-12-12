## Why

<!-- What problem does this solve, who does it affect, and why is it worth solving? Link the issue when one exists. -->

## What Changed

<!-- Summarize the focused behavior or code changes. -->

## Why This Approach

<!-- Explain why this design is a good fit. Include meaningful alternatives and tradeoffs. -->

## Validation

<!-- List automated tests and manual checks. Add screenshots or recordings for user-facing changes. -->

## Impact and Follow-ups

<!-- Note compatibility or data risks, known limitations, and follow-up work. Write "None" when not applicable. -->

## Checklist

- [ ] This pull request addresses one focused problem, and I have explained why this change is necessary.
- [ ] I linked the relevant issue, or explained why no issue is needed.
- [ ] I added or updated tests for behavior changes, or explained why tests are not applicable.
- [ ] I ran the relevant typecheck, lint, test, and build commands.
- [ ] I updated user-facing documentation when needed.

## Upstream sync

<!-- Fill in only for pull requests that sync with upstream Claudian (branch `chore/sync-upstream-<X.Y.Z>`). Delete this section otherwise. Policy: docs/architecture/upstream-fork-policy.md -->

- [ ] I recorded the adopted Claudian version and commits (`claudianVersion` in `package.json`, this description, and `docs/architecture/upstream-compatibility.md`).
- [ ] I reviewed the major design changes and their dependencies.
- [ ] I verified Kiro CLI startup, authentication, settings, and the execution flow.
- [ ] No removed provider (every provider except Kiro) or unwanted feature came back.
- [ ] Typecheck, lint, tests, and the production build pass.
- [ ] I checked the main UI operations and session restore, manually or with automated tests.
- [ ] I recorded the notable upstream changes I did not adopt, and why.
- [ ] I updated `docs/architecture/upstream-compatibility.md`.
