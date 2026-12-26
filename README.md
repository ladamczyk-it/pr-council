# PR Council

Reviews GitHub pull requests through a debate between three AI roles: a prosecutor raises claims, an attorney defends the code, and a judge settles what they can't agree on.

**Code and pull request text are sent to Anthropic and Google.** The container that reads this untrusted code also holds your logins to both: the Claude Code login and the agy (Antigravity) login.

The app takes pull request events from GitHub, turns them into cases and reviews them one at a time in the background.

For a first review, create the [GitHub App](#github-app), start the service with [Docker](#docker) and set up the [webhook](#webhook).

## GitHub App

The council logs in as a GitHub App, so it comments as `<app name>[bot]`; personal tokens are not supported.

1. Create an App under GitHub's Settings > Developer settings > GitHub Apps.
2. Give it the repository permissions Pull requests and Contents, both read and write, and nothing more. Contents write is there because GitHub refuses to resolve a review thread without it.
3. Set up the [webhook](#webhook) in the same settings.
4. Generate a private key, and install the App on the repositories to review.

To start, the service needs `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_INSTALLATION_ID` and `GITHUB_WEBHOOK_SECRET` in `.env`. The installation id is the number at the end of the installation's settings URL. The private key can be on one line, with `\n` for each line break.

## Local setup

```bash
nvm use
npm install
cp .env.example .env   # then switch to the commented host values
npm run dev
```

`npm test` runs the tests, and `npm run qoq:check` the quality gates.

## Webhook

Any public URL that forwards to the service works. Expose only `/webhooks/github`: the app has no login.

In the GitHub App's settings (not a webhook per repository):

- Point the webhook URL to the service's `/webhooks/github` path.
- Set the content type to `application/json`. A form-encoded event is silently ignored.
- Set the webhook secret to the value of `GITHUB_WEBHOOK_SECRET`.
- Subscribe to "Pull request".

`TARGET_EVENTS` lists the pull request actions that start a case, by default `opened,synchronize,reopened,ready_for_review,edited`. `edited` counts only when the base branch changed.

Only pull requests by authors with write access get a review, never drafts or bots.

GitHub does not resend a failed delivery. After a 503 (the access check failed), redeliver it from the App's settings.

Turn on "Dismiss stale approvals" on the reviewed repositories, because the council does not withdraw its own approval. That the setting also covers a changed base branch is untested.

## Review settings

The `diff` block of `council.config.yaml` sets what the council reads:

- `ignore_globs` leaves matching files out of the diff. A glob without a `/` matches that file name in any folder.
- `max_diff_bytes` caps the size of the diff. What does not fit is left out.
- `context_lines` is the number of unchanged lines around each change.

The file is read at start, so restart the service after a change. With Docker, run `docker compose up -d --force-recreate`.

## Cases

A pull request event becomes a case. The routes below read and retry cases:

- `GET /cases` lists cases, newest first. `repo` takes `owner/name`, `status` takes a case status, `limit` defaults to 50 and stops at 100. `before` takes a case id and returns only older cases, for the next page.
- `GET /cases/:id` shows one case. It answers 404 when the case is unknown.
- `POST /cases/:id/retry` queues a case again. It answers 202 with the case id. It answers 409 when the case is not `RETRY_WAIT` or `FAILED_PERMANENT`, when it is not the newest case of its pull request, or when it changed while being retried.

The app has no login. Whoever reaches the port can read cases and retry them. The case routes answer only when the `Host` header names this machine: `localhost`, `127.0.0.1` or `[::1]`. Other hosts get 403. That check is not a login. `npm run dev` listens on every interface, so use it only on a network you trust.

A web page open in a browser on the same machine can trigger a retry. The browser sends the POST either way, and CORS headers only decide whether the page can read the answer. Changing CORS headers does not stop it.

`PORT` sets the port, and defaults to 3000. In Docker it also sets the host port on `127.0.0.1`. Set `PORT` in `.env` only. If `PORT` is exported in your shell, the compose port mapping takes the shell value while the container still reads `.env`, so the two can differ.

When a case fails for good, find it with `GET /cases?status=FAILED_PERMANENT`, read its `lastError`, fix the cause and send `POST /cases/:id/retry`. A case cut off by a restart resumes after about 10 minutes.

## Docker

You need a Linux host with Docker Compose, Claude Code logged in, and agy at `~/.local/bin/agy`.

1. Create `.env`, fill in the [GitHub App](#github-app) values and keep the container values:

   ```bash
   cp .env.example .env
   ```

2. Create the mount points, from the project folder. Without this, Docker creates the missing ones on the host as root:

   ```bash
   (
     umask 077
     mkdir -p ~/.claude/{plugins,skills,agents,commands,rules,backups,projects,sessions,daemon,shell-snapshots,file-history,paste-cache,plans,jobs}
     mkdir -p data/agy/{skills,mcp,plugin_data,knowledge,conversations,brain,bin,implicit}
     touch -a ~/.claude/CLAUDE.md
     for f in ~/.claude/settings.json data/agy/settings.json; do
       [ -e "$f" ] || echo '{}' > "$f"
     done
   )
   ```

3. Log agy in from the container. The container keeps its own agy login in `data/agy`, apart from the host's: on a desktop the host's agy keeps its login in the system keyring, which the container cannot reach. Open the printed URL, sign in and paste the code back:

   ```bash
   docker compose run --rm pr-council agy login --no-browser
   ```

   To check it, run this. It answers `Signed in`:

   ```bash
   docker compose run --rm pr-council agy login --status
   ```

4. Start the service:

   ```bash
   docker compose up -d
   ```

After changing the host's CLI settings or updating agy, recreate the container:

```bash
docker compose up -d --force-recreate
```

After updating the code of this repository, build the image again. Without `--build` the old version keeps running:

```bash
docker compose up -d --build
```

Recreate the container also when a program on the host replaces a settings file by renaming a new one over it: the running container then sees the host's version instead of the repository's.

### What the container sees

The host's `~/.claude` is mounted writable, because Claude Code refreshes its token. Nothing of the host's `~/.gemini` is mounted. agy gets `data/agy` in the project folder instead, writable, with a login and state of its own. The files in `docker/` replace both `settings.json` files (the host's for Claude Code, and the one in `data/agy`) and the host's `CLAUDE.md` (read-only). The plugins, skills, agents, commands, rules and most session history folders of `~/.claude` are empty inside, and so are agy's skills, MCP, knowledge and most session history folders.

Not everything is hidden: single files such as `~/.claude/history.jsonl` stay readable, and so do some folders, such as `~/.claude/tasks`, `uploads` and `debug`. The same goes for what agy in the container writes to `data/agy` (such as `cache/`, `log/`, `presence/` and `conversation_summaries.db`), which stays for later runs. All of `data` is also mounted at `/data`, so the agy login can be reached there too.

agy can search the web during a review, and no deny rule stops it.

### Another host uid

The image runs as uid and gid 1000. If `id -u` or `id -g` shows something else, say 1001, change two things before you build:

- In `Dockerfile`, add this line before the `WORKDIR` of the second stage:

  ```dockerfile
  RUN groupmod -o -g 1001 node && usermod -u 1001 node
  ```

- In `docker-compose.yml`, set `uid=1001,gid=1001` on every `tmpfs` line.

Do not use compose's `user:` instead, because `HOME` would become `/`.

## Health

`GET /health` answers 200 when the database and every configured CLI pass their check, and 503 when any check is `failed`.

For a CLI, `ok` means that it starts, not that it is logged in. CLI results are remembered, so they can be a minute old.

An answer can take up to about 5 seconds, so set a monitor's timeout above 6 seconds.
