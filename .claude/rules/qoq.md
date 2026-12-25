# QoQ quality gate

This project checks quality with the `qoq` CLI, configured in `qoq.config.*`:

- `npm run qoq:check` reports findings and changes nothing.
- `npm run qoq:fix` applies the automatic fixes.

For any task that changes the project:

1. Before the first change, run `npm run qoq:check`. If it already fails, stop, report the findings and ask whether to fix them first or carry on.
2. After the change, run `npm run qoq:check`. If it fails, you can try the autofix with `npm run qoq:fix`, then check again. Finish only when the check passes.
3. Never get a pass by disabling a rule, skipping a test, loosening an assertion or weakening the gate. If the bar can't be met, report that.

A task that changes nothing needs no check. During a `qoq` skill run, the skill's own gate replaces these steps.

<!-- qoq asset 3e08c5b -->
