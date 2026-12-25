---
paths:
  - '**/*.{test,spec}.{js,jsx,ts,tsx}'
  - '**/*.e2e-spec.ts'
---

# Tests

- Never assert a value someone else owns. A test that breaks when the owner changes it gets fixed by pasting in the new value, and then tests nothing.
  - Copy: in an i18n project, render with keys (the project's test setup, else a `t` that returns its key) and assert the key. Without i18n, assert the element and its state or behaviour, not its wording. Text the test passes in as data can be asserted.
  - Versions: no exact version, not the package's own, not a dependency's, not inside a snapshot or printed output. Check that it is present or well-formed.
- An expected value pinned from source stays a literal. Importing it compares the code with itself. If JSCPD flags the test against the source, fix the `jscpd.ignore` glob in `qoq.config.*`, not either file.
- In UI-to-API integration tests, intercept at the network boundary with MSW instead of mocking `fetch` or the HTTP client.
- A passing run that prints warnings isn't finished: an `act()` warning, a key warning or a stray `console.error` is a bug. Fix the cause, usually an un-awaited update, an unmocked request or a missing `key`. When the code logs on purpose, spy on the console method in that test and assert the call. Never mute stderr wholesale: no global console mock, no `onConsoleLog` filter, no `silent`.

<!-- qoq asset fba787b -->
