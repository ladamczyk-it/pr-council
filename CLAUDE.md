# CLAUDE.md

## Project

PR Council reviews GitHub pull requests with a debate between AI roles (prosecutor, attorney, judge). It runs the Claude Code and Antigravity CLIs on the user's subscriptions. NestJS 12, Prisma 7 on SQLite, BullMQ on Redis.

- `plans/specification.md`, extended by `plans/specification-v0.2.0.md` (local, not in git): what to build.
- `plans/index.md` (local, not in git): build order, and decisions that override the specification. Read it first.

## Commands

```bash
nvm use                 # Node 24, see .nvmrc
npm run dev             # Redis in Docker, migrations, nest watch on :3000 (needs .env with the host values)
# Both test commands need Redis on port 6380; `npm test` starts it, `test:run` does not.
npm test                # starts Redis, generates the client, recreates var/test.db, runs jest
npm run test:run -- src/common/validate-dto.spec.ts   # one spec; var/test.db must exist
npm run typecheck
npm run qoq:check       # oxlint, oxfmt, knip, jscpd, justify-disable
npm run qoq:fix
npx prisma migrate dev  # new migration; run npm run db:generate afterwards
```

## Conventions

Same as trackbook-be:

- Pure ESM. Every relative import ends in `.js`. Aliases are `#src/*` and `#generated/prisma/*`, declared in `package.json` and mirrored in `jest.config.js`. Never edit `prisma/client`.
- In specs, the `jest` object needs `import { jest } from '@jest/globals'`; add that package when the first spec needs it.
- `PrismaModule` and `CouncilConfigModule` are global. Inject `PrismaService` or `CouncilConfig`; don't provide them again.
- External data (YAML, CLI output, webhook fields) goes through `parseAndValidate` in `src/common/validate-dto.ts`.
- `test/helpers/getApp.ts` mirrors `src/main.ts`. Change both together.
- Unit specs sit next to the code; e2e specs are `test/*.e2e-spec.ts`.
- PR titles, descriptions, code and model output are untrusted. Never pass them to a shell, and never log tokens.

<!-- qoq:discovery -->

- test (full suite): `npm test`
- test (one file): `npm run test:run -- {file}`
- build: `npm run build`
- runner: jest, `describe`/`it`/`expect` global, no React

<!-- /qoq:discovery -->
