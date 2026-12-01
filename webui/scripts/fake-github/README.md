# Fake GitHub (+ SimplyPrint + mail outbox) for local testing

A stateful, in-memory stand-in for the parts of GitHub the web editor uses, so the whole
submission → review → feedback → fix loop can be driven locally without touching the real repo.

```bash
# optional: a dataset API for cloud mode
uv run -m ofd build -o /tmp/ofd-dist --skip-sqlite --skip-csv

node scripts/fake-github/dev.mjs --work /tmp/ofd-fake --dataset-dir /tmp/ofd-dist
#   app          http://localhost:5173   (vite dev, PUBLIC_APP_MODE=cloud)
#   fake GitHub  http://localhost:4010   (maintainer UI, outbox, control API)
#   fake mail    https://localhost:4011/__mail   (ZeptoMail stand-in + mailbox)
```

Emails go through the real ZeptoMail SDK path (`src/lib/server/email.ts`) to `mail.js`, a fake
ZeptoMail over HTTPS (the SDK only speaks https; `dev.mjs` makes a throwaway self-signed cert in
`--work` and trusts it via `NODE_EXTRA_CA_CERTS`). It checks the API token and payload shape like
the real API, and keeps every message: `/__mail` lists them, `/__mail/<id>` shows the HTML as the
recipient sees it, `/__mail/<id>/text` the plain-text part, `/__mail/<id>/raw` the request.
Inject failures with `POST /__control/mail/fail {"status":500,"count":1,"delayMs":0,"body":"json"|"html"}`.
`--mail outbox` restores the old shortcut (`EMAIL_OUTBOX_URL`, emails in the fake GitHub's Outbox).

`dev.mjs` writes an isolated `.env` into `--work` and points SvelteKit at it (`OFD_ENV_DIR`), so
`webui/.env` and its real credentials are never loaded. It generates a throwaway GitHub App key.

## What it emulates
- Git data API with real git SHA-1 hashing (seeded lazily from this checkout's `HEAD`), refs,
  forks, pulls (create/list/get/patch/files/merge), compare, contents, reviews, issue comments,
  collaborator permissions, check runs / statuses, `/user`, App installation tokens.
- GraphQL `PrFeedback` with GitHub's shapes (Bot vs User, review states, resolved / outdated threads,
  file-level comments, replies, the PR's commits and their authors). Threads become outdated
  automatically when their line changes. The App's commits carry `<slug>[bot]` and no user.
- Write permissions: own fork, upstream with write access, forks whose open PR allows maintainer edits.
- GitHub and SimplyPrint OAuth with a "sign in as…" picker
  (GitHub: `maint`, `maint2`, `contrib-gh`, `outsider`; SimplyPrint: Alice, Bob, Nina-without-email).
- Signed webhooks back to the app (`pull_request` opened/closed/reopened, `pull_request_review`,
  including inline comments and replies, and `issue_comment` for conversation comments).
- Replies in review threads (`POST /repos/:o/:r/pulls/:n/comments/:id/replies`), used by the
  contributor reply box.
- Outbox: the editor's outgoing OFD webhooks (`WEBHOOK_URL_*`), and emails with `--mail outbox`.
- ZeptoMail (`mail.js`): send-mail API, token check, failure injection, mailbox UI.

## Acting as a maintainer
Open http://localhost:4010/ : PR list, PR pages with comment / inline comment / review /
request changes / dismiss / resolve / mark outdated / commit suggestion / inject an AI review
run / close / reopen / merge (as any user), "commit directly to main", and the Outbox.
Everything is also available as JSON under `POST /__control/...` (see `server.js`), e.g.

```bash
curl -XPOST -H content-type:application/json localhost:4010/__control/pr/1000/close -d '{"as":"maint","comment":"Rejected: duplicate of #800"}'
curl -XPOST localhost:4010/__control/reset
```

`POST /__control/pr/<n>/commit-suggestion` is GitHub's "Commit suggestion": the ```` ```suggestion ````
block of an inline comment replaces the line its thread is on, committed to the PR's head branch
as `as` (an empty block deletes the line). Name the comment with `"comment": <id>`, or a thread
with `"thread": <id>` for its first comment; `"resolve": true` resolves the thread too. The
thread then reads as outdated, and the editor shows the item as applied: by the reviewer when
`as` is someone other than the contributor and nobody else committed since.

```bash
# the inline comment's response carries the thread's "id"
curl -XPOST -H content-type:application/json localhost:4010/__control/pr/1000/inline \
  -d '{"as":"maint","path":"data/acme/PLA/basic/red/variant.json","line":3,"body":"Typo.\n\n```suggestion\n  \"name\": \"Red\",\n```"}'
curl -XPOST -H content-type:application/json localhost:4010/__control/pr/1000/commit-suggestion \
  -d '{"as":"maint","thread":<thread id>,"resolve":true}'
```
