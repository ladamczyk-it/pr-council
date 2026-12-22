# PR Council

Reviews GitHub pull requests through a debate between three AI roles: a prosecutor raises claims, an attorney defends the code, and a judge settles what they can't agree on.

**Status: scaffold.** The app starts and has its database, configuration and Docker files, but no routes yet.

## Local setup

```bash
nvm use
npm install
cp .env.example .env   # then switch to the commented host values
npm run dev
```

`npm test` runs the tests and `npm run qoq:check` the quality gates.
