# PR Council

Reviews GitHub pull requests through a debate between three AI roles: a prosecutor raises claims, an attorney defends the code, and a judge settles what they can't agree on.

**Status: scaffold.** The app starts and has its database, configuration and Docker files, and runs queued cases in the background, but has no routes yet.

## Local setup

```bash
nvm use
npm install
cp .env.example .env   # then switch to the commented host values
npm run dev
```

To start, the service needs `GITHUB_TOKEN`, or all of `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` and `GITHUB_APP_INSTALLATION_ID`, with Pull requests and Contents both read and write. Contents write is there because GitHub refuses to resolve a review thread without it.

`npm test` runs the tests, which need Docker for Redis, and `npm run qoq:check` the quality gates.

Don't run `npm run dev` and the container at the same time. They share one Redis but not the database, so each would take the other's jobs.

## Docker

The container uses the host's `~/.claude` and `~/.gemini` logins. Run this once before the first `docker compose up`, or Docker creates the missing mount points on the host as root:

```bash
mkdir -p ~/.claude/{plugins,skills,agents,commands,rules} ~/.gemini/config/{plugins,skills,agents} ~/.gemini/antigravity-cli/{skills,mcp,plugin_data,knowledge}
touch -a ~/.claude/CLAUDE.md ~/.gemini/GEMINI.md
for f in ~/.claude/settings.json ~/.gemini/antigravity-cli/settings.json ~/.gemini/config/{config,mcp_config,hooks}.json; do
  [ -e "$f" ] || echo '{}' > "$f"
done
```

Inside the container, the files in `docker/` replace the host's settings, CLAUDE.md, GEMINI.md and agy MCP list and hooks (read-only), and the host's plugins, skills, agents, commands, rules and knowledge folders are empty. Login files are untouched. `~/.gemini/settings.json` is not overridden, because it selects the login method, so anything else set in it still applies. agy runs hooks even with tools denied; that it reads global hooks from `~/.gemini/config/hooks.json` is inferred. None of this is verified with real logins.
