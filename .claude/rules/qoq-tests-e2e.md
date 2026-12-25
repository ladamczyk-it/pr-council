---
paths:
  - '**/e2e/**/*.{js,jsx,ts,tsx}'
---

# Playwright

- `page.getByTestId(...)` first. Role and label queries for accessibility requirements.
- A test that drives a timer or playback asserts a pre-action state that differs from the end state, or it stays green when the feature does nothing. Call `page.clock.install()`, then `pauseAt`, and advance only with `runFor`, one interval per step, or real time fires the interval while the assertion retries.
- Show such a test red once, for example by disabling the action.

<!-- qoq asset 6d2a461 -->
