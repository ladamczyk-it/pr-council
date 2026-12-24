# PR Council

Reviews GitHub pull requests through a debate between three AI roles: a prosecutor raises claims, an attorney defends the code, and a judge settles what they can't agree on.

**Status: in development.** The app takes pull request events from GitHub, turns them into cases and runs queued cases in the background.

## Local setup

```bash
nvm use
npm install
cp .env.example .env   # then switch to the commented host values
npm run dev
```

The council logs in as a GitHub App, so it comments as `<app name>[bot]`; personal tokens are not supported. To start, the service needs `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_INSTALLATION_ID` and `GITHUB_WEBHOOK_SECRET`, for an App installed on the reviewed repositories with Pull requests and Contents both read and write. Contents write is there because GitHub refuses to resolve a review thread without it.

`npm test` runs the tests, and `npm run qoq:check` the quality gates.

## Webhook

In the GitHub App's settings (not a webhook per repository):

- Point the webhook URL to the service's `/webhooks/github` path.
- Set the content type to `application/json`. A form-encoded event is silently ignored.
- Set the webhook secret to the value of `GITHUB_WEBHOOK_SECRET`.
- Subscribe to "Pull request".

`TARGET_EVENTS` lists the pull request actions that start a case, by default `opened,synchronize,reopened,ready_for_review,edited`. `edited` counts only when the base branch changed.

Only pull requests by authors with write access get a review, never drafts or bots.

GitHub does not resend a failed delivery. After a 503 (the access check failed), redeliver it from the App's settings.

Turn on "Dismiss stale approvals" on the reviewed repositories, because the council does not withdraw its own approval. That the setting also covers a changed base branch is untested.

## Cases

A pull request event becomes a case. The routes below read and retry cases:

- `GET /cases` lists cases, newest first. `repo` takes `owner/name`, `status` takes a case status, `limit` defaults to 50 and stops at 100. `before` takes a case id and returns only older cases, for the next page.
- `GET /cases/:id` shows one case. It answers 404 when the case is unknown.
- `POST /cases/:id/retry` queues a case again. It answers 202 with the case id. It answers 409 when the case is not `RETRY_WAIT` or `FAILED_PERMANENT`, when it is not the newest case of its pull request, or when it changed while being retried.

The app has no login. Whoever reaches the port can read cases and retry them. The case routes answer only when the `Host` header names this machine: `localhost`, `127.0.0.1` or `[::1]`. Other hosts get 403. That check is not a login. Behind a reverse proxy, expose only `/webhooks/github`. `npm run dev` listens on every interface, so use it only on a network you trust.

A web page open in a browser on the same machine can trigger a retry. The browser sends the POST either way, and CORS headers only decide whether the page can read the answer. Changing CORS headers does not stop it.

`PORT` sets the port, and defaults to 3000. In Docker it also sets the host port on `127.0.0.1`. Set `PORT` in `.env` only. If `PORT` is exported in your shell, the compose port mapping takes the shell value while the container still reads `.env`, so the two can differ.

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

## Health

`GET /health` answers 200 when the database and every configured CLI pass their check, and 503 when any check is `failed`.

For a CLI, `ok` means that it starts, not that it is logged in. CLI results are remembered, so they can be a minute old.

An answer can take up to about 5 seconds, so set a monitor's timeout above 6 seconds.
