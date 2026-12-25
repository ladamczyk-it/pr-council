---
paths:
  - '**/*.{test,spec}.{jsx,tsx}'
---

# React Testing Library

- `userEvent` over `fireEvent`, and await it: `await userEvent.click(...)`.
- Select every element the test reads or acts on by `data-testid`, a button you click included: copy, roles and labels change with design and translation. Add the attribute to the component when it is missing. Query by role or label only where the requirement is about accessibility.
- Query the DOM only through Testing Library, never `container.querySelector`.
- Use `waitFor` for anything that resolves asynchronously.

<!-- qoq asset c61fde0 -->
