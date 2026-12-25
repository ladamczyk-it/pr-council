# Project structure

- Code lives in `src/<feature>/`, with `<feature>.module.ts` where it is a Nest module. Shared helpers go in `src/common/`.
- File and folder names are kebab-case, with Nest suffixes (`.service.ts`, `.controller.ts`, `.dto.ts`). `test/helpers/` files are camelCase.
- Unit specs are `*.spec.ts` next to the code. E2e specs are `test/*.e2e-spec.ts`. `test/*.manual.ts` files are run by hand.
- Pure ESM: relative imports end in `.js`. Aliases are `#src/*` and `#generated/prisma/*`.
- Never edit `prisma/client`.
