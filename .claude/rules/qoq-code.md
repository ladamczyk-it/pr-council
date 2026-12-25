---
paths:
  - '**/*.{js,jsx,ts,tsx,mjs,cjs}'
---

# Code: names say what, comments say why

- Name things for what they mean, spelled out, so a reader needs no comment to learn what something is: `retryDelayInMilliseconds`, not `rd`. Keep names fixed by an external contract, and acronyms more familiar than their expansion (`id`, `url`).
- Rename a private or local name only in a file you are already changing. An exported name is an interface: rename it only when the task says so.
- A comment carries what a name can't: a rejected alternative, an edge case, an outside constraint, an unshown unit. If it restates the code, fix the name instead.
- An existing comment may be the only record of why the code is this way. Remove or rewrite it only when it is false, or a name, type or test in the same change now carries its fact. "Redundant" and "obvious" are not reasons.

<!-- qoq asset 613649f -->
