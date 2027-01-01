# BKD - Changelog

Change history for tasks, plans, and decisions. Entries are appended newest-last.

Entry format:

```markdown
## YYYY-MM-DD HH:MM [tag]

[content]
```

Tags: `[progress]`, `[BUG-P0]`, `[BUG-P1]`, `[pitfall]`, `[decision]`.

---

## 2026-09-10 02:10 [decision]

Realigned `docs/task/` and `docs/plan/` with the current PMA formats.

- Both index files documented the retired `PREFIX-NNN` / `PLAN-NNN` ID scheme and the
  "only update the checkbox marker; never delete the line" rule. Usage, Format, and Rules
  now follow the canonical templates: IDs are `<timestamp>-<feature-slug>` (UTC minute
  precision, no sequence numbers), entries may be revised or deleted, and change history
  is recorded here.
- Existing `PREFIX-NNN` / `PLAN-NNN` files keep their names — the format reference declares
  numbered files still valid and forbids renaming them without an explicit request.
- `AUDIT-001` and `PLAN-021` entries had been inserted above the Usage section of their
  index; both were moved into the `## Tasks` / `## Plans` lists.
- Detail-file metadata normalized to the allowed field/value sets, with the reasons moved
  into `Notes` / `Annotations`:
  - Plans: `PLAN-001`, `PLAN-002` (`implementing` -> `rejected`), `PLAN-003`, `PLAN-004`
    (free-text status -> `rejected`), `PLAN-011` (added `approvedAt`, `relatedTask`),
    `PLAN-012`, `PLAN-013`, `PLAN-021` (`task` -> `relatedTask`, added `approvedAt` /
    `createdAt`).
  - Tasks: `WB-001`..`WB-004` (`in_progress` / `completed` -> `closed`, matching the `[~]`
    markers left after the whiteboard removal), `ENG-001`, `ENG-002` (free-text status ->
    `closed`).
- Added this file; `docs/changelog.md` is a required PMA artifact and is referenced by both
  index files.
- Replaced the restated PMA rules in `AGENTS.md` / `CLAUDE.md` *Project Development* with a
  pointer to `/pma` plus the project-specific facts, per the project-injection reference.

---

## 2026-09-10 05:53 [BUG-P1]

Converged every `data/`-relative path on a single `DATA_DIR`
(`20260910-0528-uploads-root-dir` / `20260910-0533-uploads-root-dir`).

- `UPLOAD_DIR` was `resolve(process.cwd(), 'data/uploads')` — the only persistent path
  derived from the cwd. lode runs BKD from `<dir>/versions/<version>/`, so attachments were
  written into the per-version directory: after an upgrade they resolved against the new
  version dir (`404 Attachment file missing`), and pruning the old version dir deleted them.
  The same split was already visible in dev — `data/db` and `data/logs` in the repo root,
  251 attachment files under `apps/api/data/uploads`.
- `BKD_DATA_DIR` is the documented override for the data directory
  (`docs/deployment.md`, successor to the launcher's `--data-dir`), but only `pid-lock.ts`
  implemented it. `root.ts` now exports `resolveDataDir(env)` / `DATA_DIR`
  (`BKD_DATA_DIR` ?? `<ROOT_DIR>/data`), and uploads, the app log, issue debug logs, the
  cleanup route, the PID lock and the default DB path all hang off it.
- A relative `DB_PATH` deliberately keeps its `ROOT_DIR` base — `.env.example` ships
  `DB_PATH=data/db/bkd.db`, which would otherwise become `<DATA_DIR>/data/db/bkd.db`.
  Only the default moved to `DATA_DIR`.
- `GET .../attachments/:id` now resolves `storedName` inside `UPLOAD_DIR` and falls back to
  the pre-change cwd location when the primary file is absent, so attachments written before
  this change stay readable. Both branches keep the SEC-025 containment check, and the
  resolution no longer trusts the DB's `storagePath` string.
- `upload-cleanup` imports `UPLOAD_DIR` instead of recomputing it, so the base cannot drift
  again. It intentionally does not prune the legacy directory.
- `BKD_DATA_DIR` documented in both `.env.example` files.
- Dev checkout: the 251 files under `apps/api/data/uploads` were moved into `data/uploads`
  (no name collisions) and the empty `apps/api/data` tree removed.
- Verified: `bun run lint`, `bun run typecheck`, `bun run test:api` (676 pass),
  `bun run test:frontend` (96 pass), `bun run build`.

---

## 2026-09-10 06:14 [BUG-P1]

Follow-up to the `DATA_DIR` convergence: `DB_PATH` now resolves from `DATA_DIR` too
(`20260910-0528-uploads-root-dir`).

- The first pass kept a relative `DB_PATH` anchored at `ROOT_DIR` to protect the shipped
  `DB_PATH=data/db/bkd.db` example. That preserved exactly the kind of exception the task
  set out to remove, leaving `DATA_DIR` as "the single source, except for the database".
- `resolveDbPath()` now treats `DATA_DIR` as the only base: absolute `DB_PATH` verbatim,
  relative resolved inside `DATA_DIR`, default `<DATA_DIR>/db/bkd.db`. With `BKD_DATA_DIR`
  unset the default is byte-identical to the old `<ROOT_DIR>/data/db/bkd.db`.
- Compatibility: a relative `DB_PATH` changes meaning (`data/db/bkd.db` was
  `<ROOT_DIR>/data/db/bkd.db`, now `<DATA_DIR>/data/db/bkd.db`). When the new location holds
  no database but the old one does, the old file is used — an empty database created beside a
  populated one is indistinguishable from data loss. `docs/bkd.lode.toml` already suggests an
  absolute path and is unaffected.
- `pid-lock.ts` and `db/reset.ts` each carried their own copy of the old parsing rule; both
  now call `resolveDbPath()`, so there is a single implementation.
- Shipped examples moved to the `DATA_DIR`-relative form (`DB_PATH=db/bkd.db`) in both
  `.env.example` files; `docs/development.md` gained a `BKD_DATA_DIR` row and the corrected
  `DB_PATH` default; the stale "ROOT_DIR-relative defaults" comment in
  `scripts/migrate-to-lode.ts` was fixed.
- Verified: `bun run lint`, `bun run typecheck`, `bun run test:api` (677 pass),
  `bun run test:frontend` (96 pass), `bun run build`.

---

## 2026-09-10 07:26 [decision]

Dropped Claude Fable 5 from the `claude-code` model catalog, keeping only 5.1
(`20260910-0724-drop-fable-5`).

- `CLAUDE_MODELS` no longer lists `claude-fable-5` / `claude-fable-5[1m]`; the 5.1 pair and
  the Opus/Sonnet entries are unchanged.
- This reverses the reason 86f9d78 kept Fable 5 listed. `pickExecutionModel` keeps a pinned
  selection only while it exists in the catalog, so an issue pinned to `claude-fable-5` now
  resolves to the catalog default (`claude-opus-5`) on its next execution rather than staying
  on Fable 5. Requested with that behaviour understood; no data migration — the stored
  `model` value is simply no longer matched.
- Verified: `bun run lint` (0 errors), `bun run typecheck`, `bun run test:api`
  (677 pass), `bun run test:frontend` (96 pass), `bun run build`.

---

## 2026-09-12 19:55 [progress]

Projects can carry free-form tags, and the dashboard filters by them
(`20260912-1920-project-tags`).

- `projects.tags` is a single TEXT column holding a JSON array (migration `0024`), the same
  denormalized shape `issues.tag` already uses. No tag table, no registry, no per-tag
  colour or rename — a normalized `tags` + `project_tags` pair was rejected as unjustified
  at a scale where the whole project list ships in one response.
- `parseTags` / `serializeTags` moved from `routes/issues/_shared.ts` to `utils/tags.ts` so
  the projects route does not have to import from the issues route. `normalizeTags` is new:
  it trims, collapses internal whitespace, and drops case-insensitive duplicates keeping
  first-seen casing, so `web` / `Web` / `web ` cannot become three tags. Both project write
  handlers call it, so create and update cannot diverge.
- Contract: `tags` on `Project`, `CreateProject`, and `UpdateProject`; at most 20 tags of at
  most 50 chars each. `null` and `[]` both clear the set; omitting the field leaves it
  untouched. Purely additive — existing clients and the `bkd` skill are unaffected.
- Dashboard: a chip row above the grid (`All` + one chip per tag, single-select, not
  persisted) narrows the active project list; tags render as badges on each card. The
  archived section is untouched.
- Drag reordering is disabled while a filter is active. `HomePage` derives the fractional
  sort key from the *rendered* neighbours, so a drop inside a filtered subset would have
  silently reordered against an unrelated project.
- Verified: `bun run lint` (0 errors, 2 pre-existing warnings), `bun run typecheck`,
  `bun run test:api` (684 pass, 1 fail), `bun run test:frontend` (99 pass),
  `bun run build`, and `bun run db:generate` reporting no further changes. The single API
  failure is `api-execution > async execution transitions to running then completed`, a
  pre-existing 5s-timeout flake under full-suite load — reproduced identically on a clean
  `HEAD` worktree (676 pass, 1 fail) and passing in isolation.

---

## 2026-09-13 00:42 [BUG-P1]

Fixed message-list overlap and streaming scroll instability
(`20260912-2116-message-list-rendering` / `20260912-2124-message-list-rendering`).

- Align virtual measurements with message IDs and preserve the visible anchor across history insertion, live-window trimming, and the 80-row layout threshold.
- Follow streaming and delayed height changes without restarting smooth-scroll animations; preserve deliberate upward scrolling and reset state for a new conversation.
- Skip unchanged conversation-row renders and repeated HTML sanitization. In the browser sample, 30 updates dropped from 1,818 sanitizations to 30 while retaining tool, command-output, task-plan, and duration updates.
- Added 17 regression cases. All 116 frontend tests, repository lint (two existing warnings), API/frontend typecheck, and containerized frontend build passed. Browser history, width-change, expansion/collapse, and streaming checks passed.
- `bun run check` retains the previously documented API-suite failure: `async execution transitions to running then completed` / `waitFor timed out after 5000ms` (684 pass, 1 skip, 1 fail, 1 error). The test passed in isolation in the same container; backend code is unchanged.

---

## 2026-09-13 00:40 [progress]

Replaced the create-issue status dropdown with a switch
(`20260913-0023-create-issue-status-toggle`).

- Creation only ever produced two outcomes — queue (`todo`) or create and execute
  (`working`, which the server also derives from `review`) — so the four-status dropdown
  offered choices that collapsed server-side. The status property row now uses the same
  `Switch` control as the worktree row, with the status dot and name beside it.
- `initialStatusId` from a board column is folded onto the two states: `working` and
  `review` preselect on, everything else (including the `done` column's `+` button)
  preselects off, so creating from the `done` column now queues a `todo` issue instead of
  a pre-completed one.
- No new i18n keys: the label reuses `statusName.Todo` / `statusName.Working`.
- Added 4 regression cases (`create-issue-status.test.tsx`). `bun run check`: lint 0 errors
  (2 pre-existing warnings), typecheck clean, 120 frontend tests pass; the API suite keeps
  the documented `async execution transitions to running then completed` timeout flake
  (684 pass, 1 fail), which passes in isolation and touches no changed code.

---

## 2026-09-16 05:25 [BUG-P1]

Centered the sidebar rail on the active project
(`20260916-0520-sidebar-active-project-scroll`).

- `AppSidebar` renders projects in a scroll container with a hidden scrollbar, and never
  scrolled the active entry into view. With enough projects the selection highlight sat
  outside the visible range, so nothing on screen told the user which project was open —
  the list view made it obvious because the rail is the only project indicator there.
- `ProjectButton` now calls `scrollIntoView({ block: 'center' })` when it becomes active,
  which covers both mount and a project switch. Pages that pass an empty
  `activeProjectId` (the review page) still do not scroll.
- The page shells are `h-full` with no scrolling ancestor, so centering moves the rail only.
- `MobileSidebar` has the same pattern in its drawer list; left untouched, not reported.
- Added 3 regression cases (`app-sidebar.test.tsx`). `bun run check`: lint 0 errors
  (2 pre-existing warnings), typecheck clean, 123 frontend tests pass; the API suite keeps
  the documented `async execution transitions to running then completed` timeout flake
  (684 pass, 1 fail), which passes in isolation and touches no changed code.

## 2026-09-22 04:00 [decision]

Merged `main` into `release` for the release -> main promotion (#145).

- `release` carried the dependency-upgrade plan as `PLAN-020`, while `main` had
  already allocated `PLAN-020` to the cron soft-delete fix. Renamed the release
  plan to `20260909-0230-upgrade-dependencies.md` (its 2026-09-09 02:30 creation time)
  and updated the references in `DEV-004` and the plan index. `PLAN-020` on
  `main` is unchanged.
- `MarkdownContent` conflict resolved in favour of the streamdown renderer from
  #144; the Shiki memoization fix from the message-list work no longer applies
  because that code path was removed. The message-list test for it was
  superseded by the streamdown tests.

## 2026-09-22 17:12 [progress]

20260922-1703-mobile-desktop-ui-parity / 20260922-1704: aligned mobile and desktop UI
and finished the BKD rename.

- Global page links (Review, Cron, Local sessions) now come from one list,
  `lib/global-pages.ts`, rendered by the desktop rail, the mobile sheet and both
  home-page menus. The mobile sheet header shows the configured server name
  (fallback `BKD`) and the SSE connection indicator. `/cron` and `/sessions` render
  the desktop rail and the mobile menu trigger like `/review`.
- Create-issue dialog is full-screen and scrollable below `md`. Dialog width
  overrides use the `sm:` prefix so the base `sm:max-w-sm` no longer wins between
  640 and 767px (`CreateIssueDialog`, `SettingsLayout`, `FilePreviewModal`,
  `DirectoryPicker`, `CreateProjectDialog`, local-sessions import dialog).
- Mobile touch targets: list-panel and kanban header buttons are 36px below `md`;
  search, tag, description and title-edit inputs use 16px text below `md`.
- Branding: `AppLogo` alt, `manifest.json`, package descriptions and the bundle
  defines (`__BITK_*` -> `__BKD_*`) now say BKD. Favicon glyph stays `BK`.
- Discovered and filed separately: 20260922-1712-api-execution-suite-order-flake.

## 2026-09-24 08:05 [progress]

20260923-1133-grok-engine: added Grok Build (`grok`) as a third engine type.

- `executors/grok/`: headless executor (`-p ... --output-format streaming-messages-json
  --permission-mode bypassPermissions`, `-s` for a new session, `-r` to resume, SIGTERM
  to cancel) and a self-contained normalizer that maps Grok's tool set and decodes its
  typed JSON tool results. Availability and models come from `grok --version` and
  `grok models`.
- `'grok'` wired into `EngineType`, built-in profiles, the executor registry, slash-command
  cache, virtual-engine reserved ids, settings validation, and safe-env (`XAI_API_KEY`,
  `GROK_HOME`). The context-usage pipeline stage now also runs for grok.
- `register.ts`: the stdout-pipe-broke diagnostic is skipped after an interrupt — grok
  closes stdout before exiting on SIGTERM, which is shutdown, not breakage.
- Out of scope: local session browser/import, virtual engines based on grok, slash-command
  discovery, usage panel, mid-turn messages, interactive permission approval.
- Verified end to end on grok 1.0.41 against an isolated API instance: execute, follow-up
  with context, cancel mid-command, resume after cancel; token/cost and context window
  recorded.

## 2026-09-24 10:05 [progress]

20260924-0914-cursor-engine: added Cursor CLI (`cursor`) as a fourth engine type.

- `executors/cursor/`: headless executor (`cursor-agent -p --output-format stream-json
  --force --trust --workspace <dir> --resume <id> [--model <m>] <prompt>`, SIGTERM to
  cancel) and a self-contained normalizer for the `system/init`, `thinking` delta,
  `assistant`, `tool_call` (`<name>ToolCall.{args,result}`) and `result` events.
  Token usage comes from `result.usage` (input + cache read + cache write).
- `--resume <uuid>` creates the session when the id is unknown, so BKD's pre-generated
  `externalSessionId` is passed on the first turn; no `create-chat` round-trip.
- Only `cursor-agent` is resolved (PATH, then `~/.local/bin`): the primary `agent` name
  collides with grok's alias, and every Cursor run rewrites `~/.local/bin/agent` to
  point at itself.
- `'cursor'` wired into `EngineType`, built-in profiles, the executor registry,
  slash-command cache, virtual-engine reserved ids, settings validation and safe-env
  (`CURSOR_API_KEY`). Frontend gets an engine icon.
- Pitfall: the CLI blocks when stdin is an inherited pipe (`create-chat` hung for
  minutes); every subprocess uses `stdin: 'ignore'`.
- Out of scope: partial-output streaming, local session browser/import, virtual
  engines based on cursor, slash-command discovery, MCP approval, plan mode.
- Verified end to end on cursor-agent 2026.09.23-86fc751 against an isolated API
  instance: probe (installed + authenticated, 241 models), execute, follow-up with
  context, cancel mid-command (SIGTERM, exit 143, session kept), follow-up after cancel.

## 2026-09-29 10:50 [BUG-P1]

Agent messages could not be selected — and therefore not copied — by long-pressing
on a touch device; user messages in the same stream selected normally.

Not a touch-event problem: neither message component registers a pointer or touch
handler. The difference is the render path. A user message is a plain `div`
(`LogEntry.tsx`, `UserMessageEntry`), while an agent message goes through
`MarkdownContent` → Shiki → `dangerouslySetInnerHTML`, and Shiki wraps its output in
`<pre class="shiki" tabindex="0">` which `.markdown-shiki .shiki` then made a
horizontal scroll container. A focusable element resolves a long press as focus, a
scrollable one resolves it as a pan; the global `* { touch-action: manipulation }`
compounds both.

- `MarkdownContent.tsx` sanitizes with `FORBID_ATTR: ['tabindex']`. DOMPurify's
  default allowlist includes `tabindex` (`dompurify/src/attrs.ts`), so the attribute
  had been surviving into the DOM.
- `.markdown-shiki .shiki` drops `overflow-x: auto` for `visible` — the rule already
  sets `white-space: pre-wrap` and `word-break: break-word`, so the body wraps and the
  horizontal scroll was redundant — and adds `touch-action: auto` plus an explicit
  `user-select: text`.

Not verified on hardware: `agent-browser`'s bundled Chrome will not start in this
container (`libatk-1.0.so.0` missing), and long-press-to-select only reproduces on a
real touch device. The three causes are confirmed at the code level (Shiki output,
CSS rule, DOMPurify allowlist). If selection still fails on a phone, `tabindex` is the
first suspect. Task: `20260929-1043-mobile-agent-message-selection`.

## 2026-10-01 15:42 [progress]

The desktop rail now reveals the full project list on hover. Two-letter initials
from `getProjectInitials()` collide, and the old per-button tooltip surfaced one
name at a time, so there was no way to scan the list.

- `AppSidebar.tsx`: new `ProjectFlyout` anchored to the right edge of the rail,
  listing every project as initials plus full name, active row marked with
  `aria-current`, scrolling via a `max-height` derived from the anchor so it
  cannot overflow the viewport. The per-button tooltip is gone.
- The rail and the flyout share one hover region and close on a 120 ms delay:
  crossing the gap fires `mouseleave` on the rail before `mouseenter` on the
  flyout, which would otherwise flicker it shut.
- Rail buttons still navigate on click; `MobileSidebar` and the rest of the rail
  are untouched. New i18n key `sidebar.projects` (en/zh).

Rejected alternative: expanding the whole rail on hover. The lower half carries
the connection indicator, terminal, notes, view-mode select, global pages and
settings, all of which would have had to become labelled rows.

Task: `20261001-1538-sidebar-project-flyout`.

## 2026-10-01 16:20 [BUG-P1]

The stale-working reconciler marked starting executions as failed. An issue showed
`sessionStatus: failed` + `statusId: review` while its engine process ran a whole
turn, correcting itself only when that turn settled.

`reconcileStaleWorkingIssues()` treats `working` with no registered process as
stale, but a start is `working` from `ensureWorking()` onward and only registers
its process after the executor's spawn resolves — 2.9 s in the reported case. A
pass landing before the engine took the issue lock moved the issue back to
`review`; a pass landing after it wrote `running` but before `register()` wrote
`failed` + `review`. Skipping `pending` did not help: every engine path overwrites
it with `running` before spawning, and the existing TOCTOU re-check reads the same
unregistered process. Reported rate: 66 of 2,032 starts over 2026-07-25..10-01,
rising with concurrency.

- `EngineContext.startsInFlight` counts starts per issue. `issueEngine.trackStart()`
  raises the count synchronously — before its first `await` — awaits the start and
  releases in `finally`; `issueEngine.isStarting()` reports it.
- Every start is wrapped from before its first write that commits the issue to
  `working` until the engine returns: the follow-up, execute and restart routes,
  the cron follow-up and execute actions, `flushPendingAsFollowUp()` and
  `triggerIssueExecution()`.
- The reconciler now skips an issue that has an active process **or** a start in
  flight, in the first pass and in the re-check before the transaction. Bun's
  SQLite transaction is synchronous, so a start is either seen by the re-check or
  begins after the UPDATE and writes `working`/`running` itself.
- Secondary fix: the `issue-updated` event carries
  `{ statusId: 'review', sessionStatus: 'failed' }` for the issues whose session
  status the reconciler rewrote, instead of `statusId` alone — a client applying
  the event used to keep showing the old session status until it refetched.

Investigation, evidence and the approved proposal came from the reporter; task
`20261001-1313-reconciler-start-race`.

## 2026-10-01 16:55 [progress]

The sidebar hover flyout now lists plain project names. The initials badge on each
row duplicated the rail buttons next to it and added nothing once the full name is
shown. Row padding was retuned for text-only rows, and the active row is marked with
`font-medium` on top of the existing highlight. The rail buttons keep their initials.

Considered and dropped: showing only a few pinned projects in the rail with a "more"
button for the full list. Follow-up to `20261001-1538-sidebar-project-flyout`.

## 2026-10-01 18:50 [progress]

Reworked the sidebar hover flyout so it reads as part of the rail. It was anchored to
the top of the whole project area, so it appeared in the same place whichever icon was
hovered and bore no visual relation to it.

- The flyout opens per icon: hovering a rail icon places the flyout so that project's
  row sits level with the icon. Moving to another icon re-levels it; the rows keep the
  initials badge (reverting the plain-text rows from the previous change), at the same
  36px size as the rail icon so the two line up.
- The row belonging to the hovered icon is tinted (`data-anchor`), so the pairing is
  visible while the pointer is still on the rail.
- Placement is the pure `placeFlyout()` in `lib/flyout-position.ts`: it keeps an 8px
  margin to the viewport edges and, for a list taller than the viewport, pins the flyout
  to the margins and scrolls the matching row into line.
- The measurement runs in a layout effect, so the flyout never paints at an unaligned
  position. Hover handlers moved from the rail container onto the icons; the container
  no longer has any.

Follow-up to `20261001-1538-sidebar-project-flyout`. As before, jsdom has no layout, so
the tests stub the geometry; the real alignment against a viewport needs a look in a
browser.

## 2026-10-02 10:45 [BUG-P0]

Engine processes leaked when the spawn succeeded but a later step failed. BKD
spawned the engine before registering it with the process manager, and nothing
killed the child when registration or the Codex handshake threw. The orphan kept
working on its prompt in the project directory, its output never reached BKD,
cancel could not reach it, and it did not count toward the concurrency limit.
An orphaned `codex app-server` also held the thread's writer lock, so every later
follow-up failed with `already has an active writer` and leaked one more process.
Present since the initial commit (`cdcaa8a`).

- `ProcessManager.assertCapacity()` holds the limit check that `register()` used
  inline. Execute, follow-up, retry and restart call it before spawning, so a full
  limit no longer starts a process or sends the prompt.
- Every post-spawn step (the `externalSessionId` write and `register()`) now runs
  inside the paths' existing try blocks. On failure the child is killed
  (`killUnregistered()`, SIGKILL to its process group) and the existing revert
  runs: session `failed`, the pre-persisted follow-up message removed. Before,
  a registration failure also left the session `running`.
- `spawnFresh` / `spawnWithSessionFallback` kill the child if the session-id
  write fails.
- `CodexExecutor.spawn` / `spawnFollowUp` close the handler and kill the
  app-server when `initialize`, the auth check, `thread/start`, `thread/resume`
  or `turn/start` fails.
- Tests: `engine-spawn-leak.test.ts` (limit full before the spawn, and filled
  while spawning, for execute / follow-up / restart) and
  `codex-spawn-cleanup.test.ts` (a fake app-server rejecting `thread/resume`).

Orphans already running on a host are not reaped by this change; kill them once
(or restart BKD). Task `20261002-1007-engine-process-leak`.

## 2026-10-02 11:14 [BUG-P1]

An issue with `useWorktree` could run in the project's main checkout.
`restartIssue` and `executeIssue` called `createWorktree` unconditionally; with
the worktree already present both `git worktree add` attempts fail, and every
path swallowed the error and fell back to the base directory. A restart or a
second execute of an isolated issue therefore always edited the main checkout.

- `ensureWorktree()` (`utils/worktree.ts`) returns the worktree when its
  directory exists and is registered under the project repo, and creates it
  otherwise. Execute, restart, retry and follow-up all use it.
- There is no fallback any more. When the worktree cannot be provided (project
  directory is not a git repo, no `main`/`master`, a stale directory at the
  path) the turn fails before anything is spawned: session `failed`, the git
  error in the chat, the pre-persisted follow-up message removed.
- Tests: `worktree-reuse.test.ts`.

Task `20261002-1111-worktree-reuse`.

## 2026-10-02 11:14 [BUG-P1]

`permissionMode` was accepted by issue create, execute and follow-up but never
stored. Turns with no request of their own — auto-retry, restart, the pending
flush, and the execute triggered by moving an issue to `working` — fell back to
the engine default, `auto`, so a `plan` or `supervised` issue was re-run with
full permissions after a failure.

- New nullable column `issues.permission_mode` (migration `0025`).
- Create stores the requested mode; `executeIssue` and `followUpIssue` store an
  explicit mode when one is passed; duplicate copies it.
- Execute, follow-up spawn, retry and restart resolve
  `explicit ?? stored ?? engine default`. Existing issues have `NULL` and behave
  as before.
- The mode is not part of the issue API response.
- Tests: `permission-mode-persist.test.ts`.

Task `20261002-1111-persist-permission-mode`.

## 2026-10-02 12:24 [progress]

The sidebar project flyout no longer follows the hovered rail icon. It tracked
the hovered project id and icon position in state, moved as the pointer
travelled along the rail and tinted the hovered project's row. It now lines up
with the active project only: the active row sits level with the active
project's icon whichever icon opens it, and with no active project it opens
level with the top of the project list.

- `AppSidebar` keeps a single open/closed flag; `ProjectFlyout` measures the
  active icon and the rail itself. The `data-anchor` hovered-row marker is gone.
- Opening on hover, the close delay and crossing into the flyout are unchanged.

Task `20261002-1223-sidebar-flyout-active-anchor`.

## 2026-10-10 13:33 [progress]

lode moved from `dotns/lode` to `bkhq/lode` (versioning restarted; current
release `v0.0.2`, same asset names and config keys). All live references —
both READMEs, `docs/deployment.md`, `CLAUDE.md`, the Release workflow's install
URL and release notes, the eslint ignore comment — now point at `bkhq/lode`.
Install URLs use `releases/latest/download/` instead of a pinned version, so
the workflow's `LODE_VERSION` pin is gone; the deployment guide points at
`lode-cli self-update` instead of asking to pin. `lode-sdk.ts` was re-copied
from upstream (header comment only). Historical task and plan records keep
the old links.

Task `20261010-1333-lode-repo-move`.

## 2026-10-11 12:35 [BUG-P1]

Codex failures were invisible, so a blocked or failed turn looked like a
disconnect: the issue moved to review with no reason in the chat. `isVisible`
dropped every `error-message` entry (cc74551, meant for stderr noise), which
also hid Codex's `error` notifications, failed `turn/completed`, thread
`systemError` and the "Reconnecting… n/5" stream-disconnect retries.
Production (45 days): 16 `cyberPolicy` blocks and 8 stream disconnects, none
shown.

- Only raw stderr is hidden now: `consumeStderr` tags its entries
  `source: 'stderr'` and `isVisible` hides just those. Engine-reported errors
  reach the chat and the SSE stream; `LogEntry` labels the error kind
  (`session.errorKind.*`, en/zh).
- The stall probe no longer touches Codex. `turn/interrupt` ends a Codex turn,
  and the interrupted result was settled as `failed` (seen once in
  production on an 853k-token turn). A Codex turn is now terminated only when
  its process is dead or after `KEEPALIVE_STALL_TIMEOUT_MS` (30 min) of
  silence.
- `thread/resume` sends `excludeTurns: true`; the app-server's deprecation
  notice about full-history hydration (13 in production) stops.
- Tests: `log-visibility.test.ts`, three Codex cases in
  `gc-stall-detection.test.ts`, the resume params in `codex-protocol.test.ts`,
  `log-entry-error.test.tsx`.

The `cyberPolicy` block itself is Codex-side policy (security-audit prompts
need Daybreak access); BKD can only show it. Task
`20261011-0213-codex-failure-visibility`.

## 2026-10-11 21:29 [BUG-P1]

With a Chinese IME, the Enter that confirms a candidate saved a half-typed
issue title: the title editor treated every `keydown Enter` as submit. The
kanban panel title editor, the tag editor and the directory picker's new-folder
input had the same pattern. `lib/keyboard.ts` `isImeComposing()`
(`nativeEvent.isComposing`, or Safari's post-composition `keyCode` 229) guards
all four; a plain Enter still submits. Task `20261011-2129-ime-enter-submit`.

## 2026-10-12 03:30 [decision]

Merged `main` into `release` again for #145.

- lode references: took `main` (bkhq/lode, `releases/latest/download`, no
  `LODE_VERSION` pin); `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24` stays removed as in
  DEV-004.
- `MarkdownContent` / `index.css`: `main`'s touch-selection fix
  (20260929-1043) patched the Shiki message path that streamdown replaced.
  Ported its intent: `ShikiCodeBlock` sanitizes with `FORBID_ATTR: ['tabindex']`
  and the streamdown root carries `touch-auto select-text`. Regression test moved
  to `shiki-code-block.test.tsx`.

## 2026-10-12 15:32 [BUG-P2]

Review fixes for #145.

- Issue list row: right-click menu actions and their rename / delete dialogs
  bubbled to the row through the React tree, so an inactive row navigated to
  the issue and Space / Enter never reached the rename input. The row ignores
  clicks from outside its DOM subtree and keys not pressed on the row itself.
- `MarkdownContent` parses completed messages in streamdown's `static` mode;
  `streaming` rewrote unmatched markup (`Use ** as a wildcard`).
- `IssueContextMenuButton` has a default accessible name.
- Bun is 1.4.2 in CI, the release workflow and the deployment docs, matching
  `docs/bkd.lode.toml`; `AGENTS.md` reflects the TypeScript 7 workspaces.

Task `20261012-1532-pr145-review-fixes`.

## 2026-10-12 15:47 [progress]

The settings panel can check for an update without installing it. The vendored
lode SDK was re-copied from `bkhq/lode` (`requestCheck()`, `check_nonce` /
`checked_nonce` / `check_error`); `POST /api/settings/upgrade/check` bumps the
nonce and `UpgradeStatus` gained `checking` and `checkError`. The Update button
used to double as the check by requesting `latest`, which installed and
restarted at once; it now appears only when a newer version is advertised. A
lode older than 0.0.1 never answers the nonce, so the panel gives up after 30 s
and says so.

A Codex `error` notification the CLI retries (`willRetry: true`, e.g.
"Reconnecting… n/5") rendered as a red error box while the turn kept running;
`LogEntry` now styles it as a warning. Task `20261012-1547-lode-update-check`.

## 2026-10-12 18:17 [BUG-P1]

A diff rendered from a patch crashed into the ErrorBoundary with `FileDiff:
loadDiffFiles is required to load full files for a partial diff`. Since the
`@pierre/diffs` 1.2.12 -> 1.5.2 upgrade, `expandUnchanged: true` on a partial
change/rename diff means "load the full files" and throws without a
`loadDiffFiles` callback. `ShikiPatchDiff` and `PatchDiffView` passed it; both
now pass `false`, which renders the same since a patch has nothing beyond its
context lines. Task `20261012-1817-partial-diff-crash`.

## 2026-10-12 19:28 [BUG-P2]

A failed tool call (`is_error: true`, e.g. Bash exiting non-zero) rendered its
output as a standalone red error box while the tool call itself showed no
output, so a `git diff` that exits 1 put its whole diff in an error box. The
normalizers emit a failed result as `error-message` with `isResult: true`, and
`rebuildMessages` paired results only when the type was `tool-use`. It now
pairs both, in the main thread and in subagent threads; the tool item marks the
failure itself. Stored logs are unchanged, so existing issues render correctly
too. Task `20261012-1926-failed-tool-result-error-box`.

## 2026-10-12 22:12 [UI-P2]

Chat message layout. In Markdown render mode, streamdown's document-sized
headings (30 / 24 / 20 / 18px on a 14px body) are replaced by a compressed
`em` scale (1.5 / 1.25 / 1.1 / 1), and tables drop the framed wrapper for
hairline-separated rows with tighter cells. Agent messages sit on a tinted
rounded surface in both render modes. The "View as Markdown" dialog removed by
UI-009 is back as a footer action next to the copy buttons. The file-browser
preview is unchanged. Task
`20261012-2028-chat-heading-size-and-agent-bg`, plan
`20261012-2207-chat-message-layout`.

## 2026-10-13 01:58 [UI-P2]

Agent messages use the same card as user messages (border, 3px left bar,
padding, outer spacing) instead of a borderless tinted block, marked by a
primary-tinted bar and background where user messages stay neutral. Task
`20261013-0155-agent-message-card-style`.

## 2026-10-13 05:38 [BUG-P1]

Worktrees of deleted issues and projects were never removed, and the cleanup
stats endpoint timed out (`ERR_CONNECTION_CLOSED` after the client's 30s limit)
once they piled up: it walked every orphaned worktree file by file to size it.
Deleted issues still keep their worktree so a recycle-bin restore is lossless;
the `worktree:autoCleanup` cron now also removes it once the issue has been
deleted for more than 1 day, and hard-deleting issues removes their worktrees
before the rows go. Manual worktree cleanup runs `git worktree remove` in the
owning project's repository instead of the server cwd, so the project no
longer keeps stale `.git/worktrees` entries. Cleanup stats report the
worktree count only (`totalSize: 0`). Task
`20261013-0244-worktree-cleanup-on-delete`, plan
`20261013-0244-worktree-cleanup-on-delete`.

## 2026-10-13 05:58 [progress]

Chat area gets a turn navigator: a rail of ticks at the right-middle of the
message list, one per user message, with the turn at the top of the viewport
highlighted. Hovering a tick previews the user message and the start of the
agent reply; clicking scrolls there and stops auto-follow, in both the plain
and the virtualized list. Shown from 2 turns on `md`+ viewports; covers the
loaded turns only. Task `20261013-0540-chat-turn-navigator`, plan
`20261013-0540-chat-turn-navigator`.

## 2026-10-13 06:25 [progress]

The chat turn navigator lists every turn of an issue, not only the loaded
page: a new `GET /api/projects/:projectId/issues/:id/turns` returns one
summary per turn (user text, first reply, both cut to 300 chars, and the
visible entry count from that turn on), fetched while older history exists.
Clicking an unloaded turn loads history up to it (`loadOlderUntil`, 200 per
request) and then scrolls there; when that would load more than about 1000
entries it asks first. Ticks no longer animate when the active turn changes;
they highlight by colour and only grow on hover. Task
`20261013-0553-turn-navigator-full-history`, plan
`20261013-0553-turn-navigator-full-history`; full-list rebuild cost tracked in
`20261013-0614-incremental-chat-messages`.

## 2026-10-13 06:40 [progress]

The issue detail title bar no longer opens the issue menu on right-click; the
"..." button at its right is the only entry point. The issue list keeps its
right-click menu.

## 2026-10-13 06:55 [progress]

Top-left alignment: the rail's logo now sits in a 49px block with the same
bottom border as the page headers (logo kept at 36px like the project
buttons, centred with 6px above and below), replacing the separator that sat
8px lower; the kanban header's top row is fixed at 48px (+1px border) so the
line also meets on the board.

## 2026-10-13 08:50 [pitfall]

API tests failed whole files with `z.object(...).openapi is not a function`: `.openapi()` is
patched onto zod when `@hono/zod-openapi` is imported, and `src/openapi/schemas.ts` (which
calls it at module scope) did not import it. In the app some route loads it first; a test
importing `@/db/helpers` loaded the schemas first. A side-effect import in `schemas.ts` fixes
the order — the API suite went from 510 pass / 32 fail to 783 pass / 6 fail (the remaining 6
are `20261013-0538-spawn-leak-tests-order-dependent`).

## 2026-10-13 08:50 [progress]

`20261013-0726-workspace-side-panel`: file saves from the editor send the `modifiedAt` they
started from; the API answers 409 if the file changed on disk (an agent wrote it), and the
editor offers reload or overwrite. File listings refresh on `changes-summary` events.

## 2026-10-13 10:20 [BUG-P1]

Follow-ups from the Codex review of #149 / #150 / #151, fixed on `release`:

- Editor drafts lived in `FileBrowserContent` state keyed by relative path only: closing the Files
  tab or hiding the panel dropped them, and switching issues could show (and, via "overwrite",
  save) one worktree's draft over another worktree's same-named file. Drafts now live in
  `file-browser-store`, keyed by workspace root + path, with a `beforeunload` prompt. Saves write the
  new content and `modifiedAt` into the query cache before dropping the draft (no pre-save flash,
  no false 409).
- Issue / review pages went blank when the workspace panel was open and wide with no issue
  selected; the list-hiding rule (`lib/list-panel.ts`) now requires a selected issue.
- The upload drop zone intercepted text drags inside the editor; only file drags upload now.
- Worktree auto-cleanup skipped deleted issues whose `sessionStatus` stayed `running` after a
  failed best-effort terminate; deleted rows are now checked against live processes instead.

## 2026-10-13 18:58 [progress]

Decision events. BKD now implements the decision-event contract from the `bkd`
skill (`decision-events.md` in `zzci/skills`): a coordinating agent raises one
event per question over REST, the user decides in a global `/decisions` inbox,
and BKD wakes the raiser with a `[event-decision …]` follow-up. BKD is the
platform only and never creates an event. Routes live under
`/api/decisions/events` so `BKD_EVENT_URL=$BKD_URL/api/decisions` serves the
contract paths unchanged; `/api/events` stays the SSE stream.

Two additions to the contract: `POST …/close` lets the user end an open or
decided event without notifying anyone (status `closed`), and `POST …/notify`
resends a wake signal that failed. The skill still needs a rule for `closed`
events, which drop out of its `open`/`decided` scan.

The follow-up routing moved out of the `follow-up` route handler into
`dispatchFollowUp()` in `routes/issues/_shared.ts`; the route and the
notification both call it. Migration `0026`. Task and plan
`20261013-1706-tickets`.

Scope history: the first draft was a project-scoped ticket thread written by
hand, the second a global inbox auto-fed by `review` transitions. Both were
dropped before implementation in favour of the skill contract.

## 2026-10-13 20:06 [progress]

Chat rendering cost. `ToolPanel` kept its body inside a native `<details>`,
which hides the body but still mounts it, so every collapsed tool call in the
visible window ran Shiki, DOMPurify, `@pierre/diffs` or the Markdown renderer.
The body now mounts on the first open. Tool calls also stop using
`MarkdownContent`: Agent results and subagent text render as plain pre-wrapped
text, leaving Markdown rendering to top-level agent messages. Task
`20261013-2004-tool-panel-lazy-render`.

## 2026-10-13 20:06 [BUG-P1]

`20261013-1950-engine-protocol-drift`: Claude Code and Codex wire shapes had
moved away from what the normalizers read.

- Claude `result.total_cost_usd` is cumulative per process, and one prompt now
  yields several results. The normalizer reports the delta, so
  `issues.totalCostUsd` no longer counts the same spend two or three times.
  Totals stored before this fix stay inflated; there is no backfill.
- The empty result that closes a task notification no longer renders a line.
- `rate_limit_event` is recognised; only `status: "rejected"` is shown.
- Codex `turn/started` and `thread/started` read the nested `turn.id` /
  `thread.id`; command display uses the bare command from `commandActions`.

## 2026-10-13 20:06 [progress]

`20261013-2005-decision-capability-probe`: added `GET /api/decisions` as the
decision-events capability probe and `docs/api/decisions.md`. Removed the
outdated `skills/` copy of the BKD skill, now maintained in `zzci/skills`;
`scripts/gen-openapi.ts` defaults to `tmp/openapi.json`.

## 2026-10-13 22:14 [progress]

`20261013-2212-decision-event-retention`: added the `decision-event-cleanup`
cron action (daily at 05:00). It soft-deletes every decision event that is no longer
`open` once its `updatedAt` is more than one day old, and emits
`decision-event-updated` for each. A `decided` event whose follow-up was never
delivered is removed on the same schedule.

## 2026-10-13 22:18 [progress]

`20261013-2159-decision-telegram-interactive`: decision events can be answered
from Telegram. A Telegram notification channel with the new `interactive` flag
gets each open event as a message with option buttons; a confirmed button or a
reply to the message records the decision, and any transition redraws the
message. BKD long-polls `getUpdates`, so no inbound route was added. The decide
logic moved from the route into `decideEvent()` in `decisions/service.ts`.
Migration `0027` adds `webhooks.interactive` and `decision_channel_messages`.
`events` may now be empty on an interactive channel. Not done yet: the
`decision.*` events for one-way webhook and Telegram notifications (step 1 of
the plan).

## 2026-10-13 22:23 [progress]

`20261013-2159-decision-telegram-interactive`: decision events are now
notification events. `decision.opened`, `decision.decided`, `decision.applied`,
`decision.withdrawn` and `decision.closed` can be subscribed to on webhook and
Telegram channels; each state is delivered once per channel, with the full
event plus `decisionsUrl` and `apiUrl`. Interactive Telegram channels are
skipped and keep getting the answerable message. This completes the plan.

## 2026-10-13 22:23 [security]

`20261013-2219-webhook-local-targets`: webhook URLs may target `localhost`,
loopback, RFC 1918, CGNAT and IPv6 unique-local addresses, so BKD can notify
systems on the same host or LAN. Link-local (including `169.254.169.254`),
multicast, unspecified and reserved ranges stay blocked, at save time and at
delivery. `isPrivateHostname()` was removed; the delivery log now records
`Blocked: …` instead of `SSRF blocked: …`.
Webhook delivery no longer follows redirects, so a target cannot redirect to
a blocked address; a `3xx` answer counts as a failed delivery.

## 2026-10-14 02:40 [BUG-P1]

Second round of Codex review follow-ups on #151, fixed on `release`:

- The Files tab bound the shared browser with a null root while `/changes` was loading or had
  failed, so a worktree issue briefly (or, after an error, permanently) showed and edited the
  main checkout; it also rendered the global drawer's context while the drawer owned the browser.
  The tab now waits for the issue root, shows a retry on error, and offers "Open here" when the
  drawer owns the browser.
- Permanent cleanup of deleted issues removed the worktree (and row) of an issue whose process was
  still alive after a failed terminate; such issues and their projects are now kept.
- The workspace panel width is capped to leave the chat its minimum and re-clamps on resize.
- The file tree pane is capped at 60% of the panel.
- The chat turn navigator counted queued / done / system user rows as turns, unlike the server
  turn list.
- Deleting a directory now clears unsaved drafts of the files inside it.

## 2026-10-14 02:40 [progress]

`20261013-0538-files-upload-test-poisons-suite` closed: fixed by `0e0af90` (the
`@hono/zod-openapi` side-effect import in `src/openapi/schemas.ts`).

## 2026-10-14 11:20 [BUG-P2]

Review follow-ups on #151, fixed on `release` before merge:

- `worktreeMissing` is also true for a worktree issue that has not run yet, since the worktree is
  created on first run. The Files and Review tabs said the worktree "no longer exists" for every
  such issue, and kept saying so through the first turn: `/changes` was only refetched on the
  `changes-summary` push after the turn settled. The copy now covers both cases (not created yet,
  or cleaned up; running the issue creates it), and `useIssueChanges` refetches on the issue's
  first log, state or done event while the worktree is absent.
- Permanent cleanup skipped the worktree of a deleted issue whose process came alive mid-run, but
  its hard-delete transaction only re-checked `isDeleted`, so the row went and the worktree was
  orphaned. The transaction now also skips issues with a live process.

## 2026-10-15 02:40 [progress]

Extended the issue menu, added list-view drag-and-drop, tidied kanban column headers
(task/plan `20261015-0201-issue-menu-and-list-drag`).

- Issue menu (right-click and "..."): status submenu, open in new tab, copy link on every
  surface (`showCopyLink` removed), copy issue number.
- List view: rows drag between status groups and reorder within a group; the list now
  orders by `sortOrder` like the board. Ordering/drop math lives in `lib/issue-order.ts`,
  shared with `board-store`; kanban drops now resolve the target by id, so they land
  correctly while a search filter is active.
- Kanban column headers show the count as `(n)`; only Todo and Working offer "+".

## 2026-10-15 03:05 [progress]

List-view drag now shows a custom preview card (status dot, pin, title, `#n`) next to the
pointer instead of the browser's row snapshot; the source row fades to a placeholder
(follow-up to `20261015-0201-issue-menu-and-list-drag`).

## 2026-10-15 03:55 [progress]

Moved issue drag on the kanban board and in the list panel from pragmatic-drag-and-drop to
dnd-kit, after the bks board (task/plan `20261015-0315-dnd-kit-board-restyle`).

- A lifted copy follows the pointer while the source stays dimmed in place; the own group
  slides open a gap, another group shows a dashed slot the dragged item's height, and the
  target group gets a ring. Replaces the native custom drag preview added earlier today.
- Shared drag layer in `components/issue-drag/`; `stores/board-store.ts` removed.
- Kanban restyled: fixed-width columns, bks card surface (ring, lifted overlay), dashed
  empty-column placeholder, right-click menu on cards. Card content keeps its original
  layout (`#n` + "..." on top, title, tags), per user feedback; the column body gets 1px of
  top padding so the scroll container does not clip the first card's ring.
- Added `@dnd-kit/core@^6.3.1`, `@dnd-kit/sortable@^10.0.0`, `@dnd-kit/utilities@^3.2.2`;
  pragmatic-drag-and-drop remains for HomePage project ordering.

## 2026-10-15 04:15 [progress]

Kanban header now uses the list panel's background (`bg-secondary`, `border-border/60`)
instead of `bg-card`, so both views share the same top bar color.

## 2026-10-15 04:25 [progress]

Kanban columns fill the board width again (`flex-1`, `min-w-[260px]` on desktop,
`min-w-[85vw]` on mobile) instead of the fixed `w-72`, which left large gaps on wide
screens.

## 2026-10-15 04:50 [progress]

Local review fixes for `20261015-0315-dnd-kit-board-restyle`:

- `CLAUDE.md`, `AGENTS.md`, `docs/architecture.md` no longer describe the deleted
  `board-store.ts`; the drag entries name dnd-kit (`components/issue-drag/`) and keep
  pragmatic-drag-and-drop only for HomePage project ordering.
- `computeDragUpdates` returns only the updates; the optimistic grouping it also built was
  read only by the removed `board-store`.
- The drag-end decision moved into the pure `planDropUpdates` (`issue-drag/drop.ts`), with
  tests for the slot index, a stale slot in another column, and a search-filtered column.

## 2026-10-15 05:40 [BUG-P1]

API tests launched the real `claude` CLI (task `20261013-0538-spawn-leak-tests-order-dependent`).

- `test/preload.ts` mocked only the codex executor. Tests that move an issue to `working`
  without an engine ran on the default `claude-code` and spawned the real CLI in the
  repository root; the startup probe also ran `claude --version`, `claude auth status` and
  `claude -p -- /` discovery. Since at least 2026-10-13, 42 test-started sessions with
  replies (some ran read-only Bash) and 30 discovery sessions were written to the user's
  Claude session history. The leftover processes held process-manager slots, which timed
  out `engine-spawn-leak` and `api-execution` in the full suite. CI has no `claude` binary,
  so it stayed green.
- The preload now wraps `spawnNode` / `runCommand` and throws for engine CLIs, so every
  executor, the probe and discovery fail like a missing binary. Pinned by
  `test/no-real-engine-cli.test.ts`.
- Full API suite: 917 pass / 0 fail (was 907 / 6), twice in a row. Also closes
  `20260922-1712`, `20261002-1046`, `20261013-2222`.

## 2026-10-15 06:20 [progress]

The workspace panel toggle no longer jumps (task `20261015-0610-workspace-toggle-fixed`).
On desktop `ChatArea` renders one toggle pinned to the top-right corner above the panel,
for both states; the inline panel's tab bar keeps an empty slot for it instead of its own
hide button, and the chat header keeps one only while the panel is closed. Mobile is
unchanged (header show button, fullscreen panel hide button).

## 2026-10-15 06:50 [progress]

Docs brought in line with the code.

- `docs/development.md`: Vite 8 (was 7); drag & drop is dnd-kit core + sortable; removed
  the deleted `compile` / `compile:launcher` scripts and `scripts/compile.ts`; the
  self-upgrade section now describes lode; dev ports are assigned by nsl (not 3010/3000);
  background jobs are built-in cron actions (five, not two); four engines; complete route,
  table and page lists; four drawers; root `.env` for dev and for Vite; `@hono/zod-openapi`
  instead of `@hono/zod-validator`.
- `CLAUDE.md` / `AGENTS.md`: background jobs live in `cron/actions/builtins/` (no `jobs/`
  directory) and include `log-cleanup` and `issue-log-retention`; full table list; dev
  ports come from nsl; static serving covers package mode.
- `docs/architecture.md`: 28 migrations (0000–0027).
- `apps/frontend/README.md`: replaced the TanStack Start template text with a short,
  accurate pointer.

## 2026-10-16 02:45 [progress]

The chat turn rail pages instead of hiding the current turn (task
`20261016-0230-turn-rail-paging`). Beyond ~40 turns the ticks overflowed a scroll area
whose hidden scrollbar started at the top, so the highlighted (newest) turn was off-screen.
Up/down buttons now page the rail and disable at each end, and when the turn in view
changes off-screen the rail centers its tick.

## 2026-10-16 03:30 [feature]

`20261015-2352-issue-message-search`: full-text search over chat messages.

- Migration `0028` adds `issues_logs_fts` (FTS5, `trigram` tokenizer so CJK substrings match) over
  visible user and agent messages, synced by triggers on `issues_logs` and backfilled once.
- `GET /api/projects/:projectId/issues/search?q=&limit=` returns one hit per issue (best match,
  match count, snippet). Queries under 3 characters use `LIKE`; input is always a literal phrase.
- The index is keyed by `issues_logs.rowid`, which `VACUUM` may renumber; settings cleanup rebuilds
  the index after each `VACUUM`.
- The issue list search shows a "Message matches" section below the title matches. Kanban board
  search stays title-only.

## 2026-10-16 04:15 [progress]

Lifted the upload cap and added a global upload progress indicator (20261016-0320-upload-limit-progress).

- `apps/api/src/uploads.ts`: the 10 MB per-file cap is now `MAX_UPLOAD_SIZE` = 1 GB total per
  request; `Bun.serve()` gets a matching `maxRequestBodySize` (Bun's default of 128 MB rejected
  larger bodies with 413 before any handler ran). The client-side mirror in
  `use-file-attachments.ts` checks the same total.
- `postFormData()` now uses `XMLHttpRequest` for upload progress and aborts only after 60 s
  without progress instead of a fixed 60 s total.
- New `upload-store` + `UploadProgress` floating panel (bottom-right) covering issue create,
  follow-up and file browser uploads.
- [pitfall] Multipart bodies are still parsed with `formData()`, so an upload is held in memory in
  full while the request is parsed.

## 2026-10-16 05:00 [progress]

Completed `20261016-0448-background-task-as-subagent`: background Bash tasks no longer render as subagents.

- The CLI emits `task_started` / `task_notification` for background Bash and Monitor calls as well;
  the chat rebuilder attached a subagent thread to those calls, so `ToolItems` drew them as Agent
  panels with the command output as the agent result.
- `buildToolGroup()` now attaches a thread only to `Agent` / `Task` dispatches.

## 2026-10-16 05:40 [progress]

Multipart uploads are streamed to disk instead of buffered (20261016-0424-streaming-multipart-upload).

- New `parseMultipartUpload()` / `receiveAttachments()` in `apps/api/src/uploads.ts` (dependency
  `@fastify/busboy` ^3.2.3) replace `formData()` + `saveUploadedFile()` / `validateFiles()` in issue
  create, follow-up and `/files/:root/upload`. File count and the 1 GB total are enforced while
  streaming; any failure removes what was written. Over the size limit now returns 413.
- `/files/:root/upload` writes `.bkd-upload-<ulid>` staging files in the target directory and
  renames them into place after the conflict check.
- 1000 MB upload against a real server: peak RSS +53 MB (was the full body).
- [pitfall] Under Bun a client disconnect surfaces on `Readable.fromWeb(request.body)` only as
  `close` — no `error`, no `end`. Waiting for either hangs the request and leaks a partial file.
- [pitfall] busboy reduces file names to their basename unless `preservePath: true`.

## 2026-10-17 04:50 [progress]

Upgraded decision events into a messages system (20261016-1829-messages-system).

- New `messages` table (`kind` = `decision` | `notification`, `expects` = `none` | `reply`, `level`) and
  `message_channel_messages`; migrations `0029`–`0031` copy `decision_events` and
  `decision_channel_messages` with ids preserved, rename the `decision-event-cleanup` cron job to
  `message-cleanup`, and drop the old tables.
- `decisions/` → `messages/` (service, Telegram, v1 projection). New `/api/messages` (contract v2):
  send, list, read / read-all, reply, decide, notify, ack, withdraw, close. A reply to a notification
  with `expects: reply` wakes the source issue with `[message-reply messageId=…]`; decisions keep
  `[event-decision …]`. Notifications are limited to 30 a minute per source issue.
- `/api/decisions/*` stays as the v1 contract, served in-process from the same table; the existing
  v1 route tests pass unchanged.
- SSE / bus event `decision-event-updated` → `message-updated`. New webhook events
  `message.{sent,replied,applied,withdrawn,closed}` with a `{ message, source, ref, links, server }`
  envelope; `decision.*` payloads are unchanged. Interactive Telegram chats also answer
  reply-notifications.
- Frontend: `/messages` inbox (decisions + notifications, kind filter, mark read / all read,
  reply box); `/decisions` redirects there; the sidebar badge counts open and unread messages.
- Deviation from the plan: the v2 decision create body uses the message field names
  (`title` / `body` / `source`) instead of the v1 ones; the kind filter is a select, not a tab row;
  webhook `links` carry `inboxUrl` / `apiUrl` (no per-message page).
- [pitfall] The full API suite still hits the known `api-execution` timeout
  (20261013-2222-api-execution-test-timeout); the file passes on its own.

## 2026-10-17 05:20 [bugfix]

`message-cleanup` no longer removes answered messages (20261017-0516-message-cleanup-terminal-only).

- Only `applied`, `withdrawn` and `closed` messages are soft-deleted after a day. `decided` and
  `replied` are kept however old: a sender that missed its wake used to lose the user's answer
  after a day, on `/api/messages` and the v1 `/api/decisions` alike.
- Reverses the "every non-open status" widening of 20261013-2212-decision-event-retention.

## 2026-10-17 06:10 [progress]

Merged `main` into `release` (message search, background-task subagents, streaming
uploads, messages system). `IssueListPanel` keeps the dnd-kit list and shows main's
message matches below it; `CLAUDE.md` lists the merged schema's tables and all five
built-in jobs (`message-cleanup` replaces `decision-event-cleanup`).

`api-messages.test.ts` "list > filters by ..." failed in the full local API suite on `main`
too: it shares the campaign id `camp-list` with `api-decision-events.test.ts`, whose
decisions now live in the same `messages` table. It uses its own campaign id; the full API
suite passes (968 / 0).

## 2026-10-21 09:30 [progress]

Command summaries in tool groups no longer stop at a fixed 80/90 characters plus " ....."
(task `20261021-0915-command-summary-width`). `CommandToolItem` and the grouped command
title in `LogEntry` render the whole command on one line and let CSS truncate it at the
row width, with the full command as the hover title (`compactCommand()` in
`lib/command-preview.ts`).

## 2026-10-22 06:10 [progress]

Skills page, part B of `20261022-0307-skills-management`: `/skills` lists agent skills from
disk (`~/.agents/skills` with the `skills` CLI lock, `~/.claude/skills`, and the selected
project's `.agents/skills` / `.claude/skills`) with source and agents, opens their files in
the editor, and creates, edits, copies and deletes (to `data/trash/skills/`) local skills.
CLI-installed skills are read-only. New `skills/service.ts` + `routes/skills.ts`
(`/api/skills/*`). Logged task `20261022-0600-patch-diff-options-flake` for a recurring
frontend test flake.

## 2026-10-23 03:30 [progress]

Fixed the `patch-diff-options` frontend test flake (task
`20261022-0600-patch-diff-options-flake`). Its 1 s `findByTestId` window included the cold
lazy import of `@pierre/diffs` (300-500 ms, longer under load) plus React 19's 300 ms
Suspense reveal throttle; the test now imports the library in `beforeAll`, so it measures
only the render. Assertions unchanged.

## 2026-10-23 08:00 [progress]

Skills page, part C of `20261022-0307-skills-management` (task completed): install from a
GitHub repository with a preview of its skills, update and uninstall through the `skills`
CLI (`skills/cli.ts`, one operation at a time, live output), upload of `.md` / `.zip` /
`.skill` (`skills/upload.ts`), and per-skill update status comparing the lock's
`skillFolderHash` with GitHub's tree API (`skills/updates.ts`). The delete dialog no longer
promises a restore the UI does not offer. The page adapts to small screens (list or detail,
collapsible file tree as in the workspace).

UI fixes alongside: the review list shares the project list's header height, group bars and
row menus; the sidebar marks the current global page; selects in page headers match the
button height; the mobile menu's close button sits in its header row; the turn navigator
follows the latest turn on first load; assistant messages toggle between rendered Markdown
and source.


## 2026-10-24 15:20 [decision]

The issue list panel now follows the API order (`isPinned DESC, statusUpdatedAt DESC,
issueNumber DESC`) instead of manual `sortOrder`; the kanban board keeps manual drag
sorting (option B in 20261024-1445-backend-issue-order). In the list, drag only moves an
issue to another status group. Queued messages in the chat now stay left-aligned.

## 2026-10-24 16:35 [feature]

The messages inbox moved from the `/messages` page into a global side drawer
(`MessagesDrawer`, same `SidePanel` shell as the terminal: resize, minimize, fullscreen).
Sidebar, mobile menu and home-page menus open the drawer; the waiting-count badge stays on
its button. `/messages` remains valid for webhook inbox links and opens the drawer on `/`
(20261024-1503-messages-drawer).

## 2026-10-24 16:30 [decision]

The upgrade panel shows only "new version available" (with Update) or "up to date"; lode's
failure notes (`lastError`, `checkError`, check timeout) and the raw status badge are gone,
a real install failure included (20261024-1500-upgrade-panel-lode-version). The lode badge
shows lode's version from `LODE_VERSION` / `LODE_COMMIT` (lode >= 0.3.0); `lode-sdk.ts` is
re-vendored from lode v0.3.0.

## 2026-10-24 16:30 [progress]

The issue list panel no longer drags at all, so scrolling cannot move an issue
(20261024-1615-list-panel-no-drag); the `sortable` switch added by
20261024-1445-backend-issue-order is removed. The kanban board drag is unchanged.

## 2026-10-24 19:10 [decision]

Follow-ups the user did not write are marked, not given a new entry type: they stay
`user-message` with `metadata.sender` (`agent` with the sending issue, or `system` for
message wakes and the follow-up cron), so turns, search, filters and the skill's
`types/user-message` reads are unchanged. The follow-up body takes an optional
`sender`; engines get `BKD_PROJECT_ID` / `BKD_ISSUE_ID` to fill it. Queued messages from
different senders are no longer merged into one message
(20261024-1813-agent-follow-up-messages).

## 2026-11-02 10:23 [progress]

File browser polish (20261102-1023-file-browser-polish): list dates as concrete times,
binary sniff before reading text, character-safe truncation, parallel stats, raw-file
`Last-Modified` revalidation; deletes move to `data/trash/files/` (purged by the new
`trash-cleanup` builtin after 7 days); create file/folder and rename
(`POST /api/files/:root/{create,rename}/*`); quick open by name
(`GET /api/files/:root/search`, Ctrl/Cmd+P); a virtualized file tree.

## 2026-11-02 11:10 [progress]

Completed `20261102-1100-browser-notifications`: the frontend shows browser notifications (Notification API)
when an issue moves to review or a new decision / notification opens, matching the events the webhook and
Telegram channels announce. Permission is requested on load and from a row in Settings → Notifications;
notifications show only while the window is unfocused, and clicking one opens the issue or the messages drawer.
Frontend only, no backend or SSE contract change.

## 2026-11-02 11:25 [decision]

`20261102-1100-browser-notifications` revised after review: the permission prompt is no longer shown on app
load, only from the settings button; notifications no longer require the window to be unfocused.

## 2026-11-02 11:50 [decision]

`20261102-1100-browser-notifications` reworked after review: browser notifications are now a `browser`
notification channel that the user creates and configures like Webhook and Telegram, instead of a fixed settings
row with fixed events. Deliveries go out over SSE (`browser-notification`). The channel card's event list now
wraps instead of squeezing labels into vertical columns.

## 2026-11-03 01:55 [progress]

`20261102-1100-browser-notifications`: rebuilt the Notifications settings UI on the shared primitives — `Card`
per channel with an icon tile, the event count and a one-line event summary; `Tabs` for the channel type;
`Field*` for the form; `AlertDialog` instead of `window.confirm` for deletion. The event picker keeps its
original pill toggles (checkbox and collapsible variants were tried and dropped). Added `__tests__/components/webhook-section.test.tsx`.

## 2026-11-03 02:30 [BUG-P1]

`20261102-1100-browser-notifications`: repeated deliveries for the same item (e.g. clicking Test twice) showed
nothing after the first one — a notification with an existing `tag` replaces the shown one silently. Browser
notifications now set `renotify: true`.

## 2026-11-05 11:30 [progress]

`20261105-1053-adopt-filemanager`: the file browser is now the vendored `bkhq/filemanager` (upstream `8d95a43`).
`/api/files/:root/*` and `components/files/{FileBrowserContent,FileTree,FileList,FileBreadcrumb,FileNameDialog,QuickOpenDialog}`
are gone; `/api/fm/:projectId/*` serves the project directory and each issue worktree as mounts, and
`WorkspaceFiles` renders `<FileManager />` in the drawer and the issue Files tab. Trash and upload sessions live
in `data/fm/<hash>/`, never in the project; `trash-cleanup` purges both that trash and the old
`data/trash/files/`. The Review tab is unchanged. Checked in Chromium: Markdown preview, image zoom and the PDF
viewer under the content CSP.

## 2026-11-06 02:55 [progress]

Completed `20261106-0233-react-dropzone-uploads`: chat and issue-creation attachments (`useFileAttachments`) and
the skill upload dialog use `react-dropzone` instead of hand-written drag handlers and hidden file inputs. Paste
to attach is unchanged; the skill dialog filters `.zip/.skill/.md` through dropzone's `accept`.
`bun run check` showed two API failures that already reproduce on `main` (file manager); recorded as
`20261106-0250-fm-failing-tests`.

## 2026-11-06 03:40 [progress]

Completed `20261106-0310-update-filemanager`: both workspaces declare the `@bkhq` registry
(`https://bkhq.github.io/filemanager/next/r/{name}.json`); `apps/api/components.json` is a minimal config (no
Tailwind CSS) so `shadcn add @bkhq/fm-server @bkhq/fm-driver-contract @bkhq/fm-driver-local` runs there. The API
fm sources already matched upstream; the frontend picked up upstream's tree viewport fix (`fm-react`:
`file-manager.tsx`, `file-tree.tsx`, `scroll.ts`). The CLI also rewrote BKD's customized `components/ui/*`
and pinned dependency ranges; those changes were reverted — re-check after every `shadcn add @bkhq/...`.

## 2026-11-06 03:40 [pitfall]

`20261106-0250-fm-failing-tests` closed: the two fm API failures are Bun 1.4.0 bugs, fixed in 1.4.2 (CI, release
and `docs/bkd.lode.toml` pin 1.4.2; an install whose own `lode.toml` still downloads 1.4.0 is affected at runtime). On 1.4.0 `new Response(Bun.file(p).slice(a, b).stream()).arrayBuffer()` — and an HTTP
response built that way — carries the whole file, and `Bun.write(path, new Response(stream.pipeThrough(...)))`
never settles — in the fm router that breaks Range reads (206 with the whole file) and hangs raw `write`.
Run BKD and its API suite on Bun >= 1.4.2. Agents spawned by BKD inherit BKD's runtime first on `PATH`.
The local install was moved to Bun 1.4.4 (`[runtime] version`, which lets lode use the `bun` on `PATH`); `bun run check`
is green there.

## 2026-11-06 03:30 [progress]

Workspace panel has one width: it opens at 400px (capped at 60% of the viewport) whether it is shown from the
side toggle or by opening Files / Review, and switching tabs no longer resizes it (`ensureWidth` removed, which
widened the panel to 640px for the Review tree, so the size depended on how the panel was opened).

## 2026-11-06 06:00 [progress]

Completed `20261106-0540-fm-review-plugin` (step 1 of moving Review onto bkhq/filemanager): project and worktree
mounts run the local driver with `gitChanges` (diff against `HEAD`, untracked files included), and the Files tab
loads `@bkhq/fm-plugin-review` (installed with the shadcn CLI; existing `components/ui` kept, dependency ranges
restored). BKD's Review tab, `DiffPanel` and `/changes` are unchanged until the two are compared.

## 2026-11-06 06:10 [progress]

Synced the vendored file manager with upstream `bkhq/filemanager` `e37da41` through the `@bkhq` registry: only
`fm-react`'s `file-manager.tsx` changed (explorer actions show on hover, and by default on narrow trees and
touch screens). The CLI's rewrite of `components/ui/*` and dependency ranges was reverted again.

## 2026-11-06 06:20 [progress]

Completed `20261106-0620-review-tab-fm`: the workspace Review tab shows fm's review view (`WorkspaceReview` in
`components/files/WorkspaceFiles.tsx`, same mount and workspace gate as the Files tab; opening a file switches to
Files). The kanban `IssuePanel` still uses BKD's `DiffPanel`.

## 2026-11-06 06:30 [progress]

Synced the vendored file manager with upstream `bkhq/filemanager` `6ee5b6a` (registry, shadcn CLI): `fm-react`
gains `sidebar.drives: false` (a tree of only the Changes / Starred / Recent sections — changes only with
`features.starred` / `features.recent` off) and line-count totals on the Changes header; `fm-driver-local` counts
lines of untracked text files up to 1 MiB. CLI rewrites of `components/ui/*` and dependency ranges reverted.

## 2026-11-06 06:50 [decision]

Completed `20261106-0640-single-workspace-panel`: the issue chat's right panel is one file manager, as in the
upstream demo — its tree carries a Changes section (with line totals) above the drives, a changed file opens as a
diff and "Review all changes" stacks them. No tab bar, launcher or Review tab; the folder and "N files +x −y"
buttons in the chat input both toggle the panel (the latter reads as active while it is open).
`workspace-panel-store` keeps only `isOpen` / `isMaximized` / `width`. This supersedes
`20261106-0620-review-tab-fm`: `WorkspaceReview` and its test are removed, as are the unused `workspace.*` tab keys.
The kanban `IssuePanel` still uses `DiffPanel`.

## 2026-11-06 07:15 [decision]

Completed `20261106-0659-skills-page-fm`: the Skills page shows a skill's files in the vendored file manager
(`components/skills/SkillFiles.tsx`) served by `routes/skills-fm.ts` at `/api/skills/fm/:projectId`, one mount per
skill (`<location>~<name>`). Managed skills, and project skills of a project whose skill store links outside it,
are read-only mounts. `workspaceDriver()` takes `{ git }` (off for skills). Removed: the
`GET /api/skills/:location/:name/files` and `GET|PUT …/file` routes, their schemas, service functions and shared
types, the skill file hooks and API client functions, and the components only the old editor used
(`FileEditor`, `CodeEditor`, `MarkdownRenderer`, `IconButton`, the file browser store's `wrap`) with their i18n keys.
Single-file deletes now go to the fm trash (`data/fm/<hash>/`); deleting a whole skill still uses
`data/trash/skills/`. The old 500-file / 1 MB caps are gone.

## 2026-11-06 07:35 [progress]

Follow-ups to `20261106-0659-skills-page-fm`:

- The Skills page sidebar was empty: `sidebar.drives: false` drops the mount tree, and with Starred / Recent off and
  no review on skill mounts nothing was left. `SkillFiles` now keeps the drives and passes every other skill's mount
  in `sidebar.hidden`, so the tree shows the open skill's folders (and opens in the split layout).
- Local divergence in the vendored `fm/react/file-manager.tsx`: context menus go through a new exported
  `tidyMenu()`, which drops separators left at either end or side by side by hidden items (a read-only file's menu
  ended in a separator because Delete was hidden). To be sent upstream to bkhq/filemanager; re-copying the registry
  before that lands would drop it.

## 2026-11-06 08:00 [progress]

Synced the vendored file manager with upstream `bkhq/filemanager` `37a643e` (registry contents written to their
targets; no shadcn CLI run, so `components/ui/*` and dependency ranges were untouched): `fm-react` gains
`tidy-menu.ts` (upstream `1d73deb`, the context-menu separator fix) and hides Manage drives when only one drive is
visible (`37a643e`; the Skills page, which hides every other skill's mount, no longer shows it). This replaces the
local `tidyMenu()` divergence recorded at 07:35 and its BKD-side test; every vendored fm file now matches the
registry again.

## 2026-11-06 08:10 [decision]

Merged this branch's file-manager tracking into one task and plan, `20261106-0745-filemanager-rollout`. The
merged tasks `20261106-0233-react-dropzone-uploads`, `20261106-0250-fm-failing-tests`,
`20261106-0310-update-filemanager`, `20261106-0540-fm-review-plugin`, `20261106-0620-review-tab-fm`,
`20261106-0640-single-workspace-panel` and `20261106-0659-skills-page-fm`, and the plans with the IDs
`20261106-0233-react-dropzone-uploads`, `20261106-0540-fm-review-plugin` and `20261106-0659-skills-page-fm`, were
never committed, so their detail files and index lines were removed rather than marked `[d]`; the entries above
that name them remain their history. `20261106-0600-dev-hot-reload-pid-lock` stays a separate open task.

## 2026-11-06 08:20 [progress]

Dropped the eleven `@codemirror/lang-*` direct dependencies (css, go, html, javascript, json, markdown, python, rust,
sql, xml, yaml) from `apps/frontend/package.json`; only the removed `CodeEditor` imported them. The file manager
loads languages through `@codemirror/language-data`, which declares them (and eleven more) as its own dependencies,
so they stay installed and resolvable from it: `bun install` reported no install changes, and the build's
`code-language` chunk references all 115 of its on-demand language chunks.

## 2026-11-06 08:35 [pitfall]

Regenerated `bun.lock` from scratch (`bun run clean`, lockfile deleted, `bun install`): 189 packages moved within
their ranges. `shiki` 4.5.0 -> 4.6.0 now gunzips the inlined Oniguruma WASM through `Blob.prototype.stream()`, which
jsdom lacks, so every Vitest run reported 6 unhandled rejections and exited 1 although all tests passed. The app
is unaffected (`shikiSlim` in `vite.config.ts` swaps Oniguruma for the JavaScript regex engine; Vitest does not
transform `node_modules`, so the swap does not apply there). `src/test-setup.ts` now polyfills `Blob.stream()` for
jsdom. `bun run check` is green on the new lockfile.

## 2026-11-06 09:00 [progress]

Dependencies on their latest releases: `@antfu/eslint-config` 9.5.1 -> 10.0.0, `swagger-ui-dist` 5.33.1 -> 5.34.1,
`cn` 0.4.0 -> 0.5.2, `jsdom` 30 -> 31 (everything else was already current within its range after the lockfile
rebuild). `@antfu/eslint-config` 10 adds `antfu/reasonable-newline`, which would reflow ~4,100 array and ternary
sites; it is off in `eslint.config.js` to keep the existing style. The root `typescript` stays on 6.x:
typescript-eslint 8.72.1 still requires `typescript <6.1.0`.

## 2026-11-06 10:30 [progress]

Re-copied the vendored file manager from `bkhq/filemanager` `b6790c4` (was `8d95a43`). `<FileManager />` is split
into shared state hooks and `manager-*` parts. Two upstream changes matter here: optional driver-owned trash, and
"Manage drives" now shows only when more than one drive is visible. BKD's `workspaceDriver` still uses the router's
folder trash, redirected to `data/fm/<hash>/`; `localDriver` has no trash of its own. `trash-cleanup` now calls the
router's `purgeExpired(mount)`, which replaces the removed `purgeExpiredItems`. `WorkspaceFiles` hides every drive
except the one it opens on (the issue's worktree, else the project), so the sidebar shows only that drive and no
"Manage drives".

## 2026-11-07 04:30 [progress]

Re-copied the vendored file manager from `bkhq/filemanager` `86d4883` (was `b6790c4`). The image preview now uses
`react-zoom-pan-pinch` for drag to pan, wheel or double-click to zoom, and pinch on touch. That replaces BKD's local
`media-stage.tsx` drag patch, which is dropped, and adds the `react-zoom-pan-pinch` dependency: upstream's
`registry.json` leaves it out of `fm-react`. `main` is merged into `feat/filemanager-rollout`; the vendored fm
conflicts resolved to the newer upstream copy.

## 2026-11-07 09:33 [BUG-P1]

The diff views threw `CompileError: WebAssembly.Module()` on load. `@pierre/diffs` 1.6 pulls in `@pierre/highlights`,
which compiles its embedded WASM at module load, and the CSP `script-src` did not allow it. Added `'wasm-unsafe-eval'`
to `script-src`; it permits WebAssembly compilation only, not JS `eval`.

## 2026-11-09 03:30 [progress]

Re-copied the vendored file manager from `bkhq/filemanager` `38b9f10` (was `86d4883`). Upstream adds full-screen
preview and review dialogs, zooms images to real size with stage-wide pan and a minimap, shares the shell UI between
the drive and workspace views, and declares the `react-zoom-pan-pinch` dependency in its registry. "Copy path" now
copies the real absolute path and only shows when a mount sets `absoluteRoot`, next to a new "Copy relative path".
BKD sets `absoluteRoot` on the project, worktree, and skill mounts; those directories are already visible in BKD.

## 2026-11-10 06:55 [progress]

Completed 20261110-0647-user-message-markdown: sent messages (user, queued, agent/system follow-ups) go through
`MarkdownContent` like assistant messages, following the global render-Markdown setting with a per-message source
toggle; typed single line breaks stay visible in rendered paragraphs.

## 2026-11-10 08:10 [progress]

Completed 20261110-0750-scroll-area-non-chat: BKD's vertical scroll containers outside the chat (issue/review lists,
changes tree, kanban columns, notes, messages, processes, cron/skills/sessions pages, directory picker, webhook
deliveries, skill operations, file preview, system logs) use the `ScrollArea` base component, unchanged. The chat,
horizontal-only overflow, textareas, menus, the diff virtualizer and hidden-scrollbar rails stay native.

## 2026-11-10 09:40 [progress]

Follow-up UI polish on the same branch:
- ScrollArea also covers the kanban column strip (horizontal bar), notes body (auto-height textarea), settings dialogs
  (one keyed ScrollArea per section; the logs section opts out via `fillItems`), and the project flyout.
- Resize handles sit at `z-20` with a grip; issue/review list scrollbars sit above their sticky group headers.
- Messages inbox toolbar stays fixed and wraps instead of switching layouts; zh copy for campaigns is translated.
- Left-aligned sent messages (agent/system/queued) put their footer actions at the right edge.
- The slash-command menu is built on cmdk (keyboard selection scrolls into view), floats above the chat input instead
  of growing it, and is grouped into skills / plugin commands / built-in / plugins, shared with the toolbar picker.

## 2026-11-10 12:30 [progress]

Settings -> Models: Claude Code and Codex cards get an "Update" button that runs the CLI's own updater
(`<binary> update`) and shows its output (`POST /api/engines/:engineType/update`, `GET /api/engines/updates/:id`).
One update runs at a time, with a 10-minute timeout and no cancel. Afterwards only `<binary> --version` runs and the
new version is written into the stored engine discovery; no full probe, so Claude's OAuth credential is not touched.
The list of updatable engines is `UPDATABLE_ENGINES` in `@bkd/shared`, not a method on the executor as the plan
first said: the test registry swaps in a mock Codex executor, and both sides need the list.

## 2026-11-10 12:40 [progress]

`claude-code` models are no longer hardcoded: the probe asks the CLI with a stream-json `initialize` control request
(no prompt, no tokens) and maps its `models` to full IDs, marking the CLI's `default` model as default and adding a
`[1m]` variant for each Opus, Sonnet and Fable model. The list is cached in memory and DB like other engines' and
refreshes on a re-probe; the static overlay is gone. The default model now follows the CLI's account default instead
of the fixed `claude-sonnet-5-5`. An unreachable CLI yields an empty list, so the requested model passes through.
Task: 20261110-1220-claude-dynamic-models.

## 2026-11-10 13:00 [progress]

Haiku (`claude-haiku-*`), Opus 4.x (`claude-opus-4*`), Opus 5 (`claude-opus-5`), Sonnet 4.x (`claude-sonnet-4*`),
Sonnet 5 (`claude-sonnet-5`) and Fable 5 (`claude-fable-5`) are left out of the `claude-code` model list fetched from
the CLI, as a deny list so new models still show up; Opus 5.5, Sonnet 5.5 and Fable 5.1+ stay. When the CLI's
default is an excluded model, no model is marked default. Task: 20261110-1220-claude-dynamic-models.

## 2026-11-10 13:15 [progress]

An issue can switch between engines that share its base engine (for example `claude-code` and a virtual engine built
on it) on a follow-up or through PATCH; the next turn resumes the same session with the new engine's env. A switch to
another base engine is a 400, and a change while the session runs is a 409. Issues gain a reasoning `effort`
(`low` / `medium` / `high` / `xhigh` / `max`, migration `0032`), set by execute, follow-up or PATCH and passed to the
claude-code CLI as `CLAUDE_CODE_EFFORT_LEVEL`, which overrides a virtual engine's own value; other engines ignore it.
A changed engine, model or effort no longer reuses an idle live process: it is terminated and a new one spawned (this
also fixes a model change being ignored on a kept-alive process). The chat input's model menu lists the models of all
engines sharing the base engine, grouped by engine, and claude-code issues get an effort menu.
Task: 20261110-1254-same-base-engine-switch-effort.

## 2026-11-10 13:15 [progress]

Settings → Models: every model row of a real engine has an edit button that opens a dialog for its display name and
env vars, and each engine can add custom models (an id, a name, a base model from the detected list, env vars; e.g.
`CLAUDE_CODE_EFFORT_LEVEL=high` on Fable 5.2). Stored per engine in `engine:modelConfigs`; custom models show up in
every model picker, run the CLI on their base model, and apply their env vars between project and virtual-engine env.
Virtual engines are added, edited and removed from a dialog opened on their card; the form below the engine list is
gone. Task: 20261110-1259-model-configs.

## 2026-11-11 03:30 [progress]

Re-copied the vendored file manager from `bkhq/filemanager` `92bfee0` (was `38b9f10`), including upstream's audit
fixes (authorization, S3, listings, uploads, previews), keyboard shortcuts, spring-loaded folders and the new
`headerActions` prop. The issue workspace panel drops its own "Workspace files" title bar: maximize / restore and
hide-panel go into the file manager's top bar through `headerActions`, and the chat area's floating panel toggle now
shows only while the panel is closed. The unused `workspace.files` i18n key is removed. The chat input's folder button
opens the file browser drawer, as the board and issue list do, instead of the workspace panel; the changed-files
button still toggles the panel.

## 2026-11-11 05:10 [progress]

The file browser drawer drops its own "File manager" title bar too: minimize, fullscreen and close go into the file
manager's top bar through `headerActions`, so the drawer is the file manager itself. v0.3.38 changed only the issue
workspace panel and left this drawer with two headers.
The issue workspace panel's hide button uses the close icon instead of a panel icon, which looked like the file
manager's own sidebar toggle next to it.

## 2026-11-11 14:10 [progress]

The chat input's two file buttons (folder -> file browser drawer, "N files changed" -> workspace panel on the issue
page and the old diff panel in the board's issue panel) are one button: folder icon plus the change stats, opening the
file browser drawer, whose file manager reviews changes too. The old diff view lost its last entry point and is
deleted: `DiffPanel`, `ChangesTree`, `files/TreePane`, `files/TreeRow`, `diff-view-store`, `tree-pane-store`,
`lib/path-tree`, `useIssueFilePatch` / `getIssueFilePatch`, their tests, and the `diff.*` (except `diff.openFiles`)
and old file-browser i18n keys. The backend `GET .../changes/file` route stays. Task: 20261111-1343-merge-changes-button.

## 2026-11-11 17:55 [progress]

Collapsed duplicated implementations found by a redundancy audit and removed dead code.
Task: 20261111-1734-dedupe-redundant-code.

- One `isInsideWorkspace()` (`utils/workspace.ts`) replaces the workspace-boundary check copied into the execute
  route, `triggerIssueExecution()`, the `issue-execute` cron action, `routes/git.ts` and `routes/fm.ts`.
- One `startIssueExecution()` serves the execute route and the cron action. The cron action now creates a missing
  project directory, resolves virtual engines and rejects an engine with no executor, as the route does.
- `utils/changes.ts` owns `listChangedFiles()` / `collectChanges()`; the `/changes` route and the `changes-summary`
  watcher share them. Line counts come from one `git diff --numstat -z` instead of one git process per file.
- Worktree scan and removal (`listWorktreesOnDisk()`, `removeWorktrees()`) live in `engines/issue/utils/worktree.ts`
  for both the settings cleanup route and the `worktree-cleanup` builtin, which now also removes a project
  directory left empty.
- The webhook dispatcher sends Telegram messages through `messages/telegram/client.ts`.
- Deleted: `store/message-rebuilder.ts` and its test, `utils/ring-buffer.ts`, four unused barrels under
  `engines/issue/`, the pid-lock upgrade token (nothing wrote it since the move to lode), `apps/api/src/config.ts`
  (statuses moved to `@bkd/shared`), `tools/codex-probe.ts`, `scripts/pty-feasibility/`, `ui/combobox.tsx`, the
  unused hooks `useExecuteIssue` / `useRestartIssue` / `useTerminateIssue` / `useCronJobLogs` with their client
  functions, unused store selectors, and the dependencies `bs58`, `@hono/zod-validator`, `eslint-plugin-react-hooks`.
- `ExecutionStore` is a plain array; its in-memory SQLite database and query methods had no callers.
- Frontend: `lib/drawer-store.ts` backs the terminal, messages, notes, process-manager and file-browser stores;
  `useListPanelLayout()` backs the issue and review pages; `ProjectLocationFields`, `IssueTitle` and
  `EditDialogFooter` replace copied JSX; `useNoteDraft()` replaces two copies inside `NotesDrawer`.
- REST routes keep their URLs and shapes, including `/changes/file` and `/issues/:id/terminate`.

## 2026-11-12 08:30 [progress]

Narrow chat columns: the issue toolbar above the chat input wraps instead of clipping and, by container width, folds
the delete / dev / empty-tag labels to icons and the context and usage badges to their percentage and cost. The chat
input's top row shows only the changed-file count when narrow, and the model name truncates instead of crowding it.

## 2026-11-12 10:34 [progress]

Deleted `upgrade/fixdb-01.md` and `upgrade/fixdb-01.sql`, the repair script for the migration 0009 timestamp bug in
v0.0.7–v0.0.22: no install of those versions remains. Task: 20261111-1734-dedupe-redundant-code.

## 2026-11-12 10:55 [progress]

Vendored file manager updated from upstream `92bfee0` to `1006f4d` (task 20261112-1040-filemanager-upstream-1006f4d).
The local trees matched `92bfee0`, so the five changed registry files were re-copied as they are: `react/labels.ts`,
`react/path-bar.tsx`, `react/shell-parts.tsx`, `react/use-listing-state.ts`, `react/workspace-shell.tsx`. Upstream
changes: the workspace header fits one row from 640px with a "New" menu (folder, text file, uploads) and a "View"
menu (list / grid, sort) in place of five icon buttons; a folder step of the path bar goes to that folder and the
separator after it opens a picker of the folder's entries. The API-side tree did not change.

## 2026-11-12 11:20 [progress]

Documentation brought in line with the code (task 20261112-1105-docs-cleanup).

- Deleted `docs/audit/architecture-performance-audit.md`, `backend-quality-audit.md`, `test-coverage-audit.md`
  (2026-03 / 2026-04 snapshots, none of their findings referenced anywhere) and `pr-104-audit.md` (review of a PR
  merged on 2026-03-24). `security-audit.md` and `frontend-quality-audit.md` stay, marked as historical snapshots
  and indexed by the new `docs/audit/README.md`: the first defines the `SEC-NNN` IDs cited in code, the second
  still has `U-06` – `U-08` open.
- `docs/api/`: `files.md` documented `/api/files/*`, which no longer exists, and is replaced by `fm.md` (the two
  file manager routers). New `messages.md` and `skills.md`. Added the missing routes and fields: issue search and
  turns, model configs, engine CLI update, `effort` / `engineType` / `sender` on execute, follow-up and issue
  PATCH, `worktreeMissing` / `timedOut` / `oversized` on changes, the `context-usage`, `message-updated` and
  `browser-notification` SSE events. `decisions.md` now says it is contract v1 over the messages store and
  describes the current retention. Every route of the generated OpenAPI document is covered.
- `docs/development.md`: the Architecture section repeated `architecture.md` with stale content (decision-event
  tables, `/api/files`, a decisions page, four drawers) and is now a pointer; the project tree and the environment
  variable table match the code.
- `docs/architecture.md`: engine file layout, routes, SSE events, webhook channels and events, frontend
  components and stores, shared types and the migration count corrected.
- `AGENTS.md`: the stale architecture copy is replaced by pointers; the API and runtime baseline and the
  conventions stay.
- `CLAUDE.md`: the scheduler is `cronbake`, not `baker`; SSE events, drawer stores and component areas updated.
- `README.md` / `README.zh-CN.md`: Grok Build and Cursor CLI, the file manager, messages, skills and message search.
- New task 20261112-1106-workspace-check-symlinks: `isInsideWorkspace()` compares path strings and does not
  resolve symlinks (reported by an automated security review; the behaviour predates the helper).

## 2026-11-12 11:40 [decision]

Deleted the detail files of every completed and rejected plan: 57 completed (`PLAN-005` – `PLAN-014`,
`PLAN-016` – `PLAN-021`, and every `2026MMDD-HHmm-*` plan from `20260909-0230-upgrade-dependencies` through
`20261111-1734-dedupe-redundant-code`) and 4 rejected (`PLAN-001` – `PLAN-004`: the whiteboard designs, the
claude-agent-sdk migration and its AskUserQuestion flow). A finished plan only restates work that the code, its
task and this changelog already record; what each one did is in the entries above and in git history. Their lines
in `docs/plan/index.md` stay, marked `[d]`. Task files that linked to a deleted plan now say so. The two plans
still open remain: `PLAN-015` (cron history cleanup, draft) and `20261022-0307-skills-management` (in progress).

## 2026-11-12 11:50 [decision]

Deleted the plan `20261022-0307-skills-management`. Its index marker was still `[-]`, but its task has been
`completed` since the feature shipped (browse, edit, create, copy, delete, CLI install / update / uninstall, upload,
update status); the marker was never flipped. The line in `docs/plan/index.md` is now `[d]`.

## 2026-11-12 12:05 [decision]

Deleted the detail files of finished tasks: 123 completed and 6 closed (`WB-001` – `WB-004`, the whiteboard work
removed in May; `ENG-001` and `ENG-002`, the abandoned claude-agent-sdk migration). The completed ones are every
`[x]` task except those listed below — the `AUTH`, `AUDIT`, `CI`, `CLI`, `CRON-001/002`, `DEV`, `DOC(S)`, `REL`,
`WB-005` series, the uncited `ENG` and `UI` tasks, and the `2026MMDD-HHmm-*` tasks through
`20261112-1105-docs-cleanup`. A finished task's outcome is in the code, in git history and in the entries above.
Their lines in `docs/task/index.md` stay, marked `[d]`.

Kept on purpose, although completed, because code comments, tests or `CLAUDE.md` cite their IDs as the place
where a rule is explained: `ENG-009` – `ENG-012`, `ENG-015` – `ENG-019`, `ENG-022` – `ENG-024`, `ENG-026`,
`ENG-028` – `ENG-036`, `SES-001`, `SES-002`, `UI-004`, `UI-006`, `20260912-1920-project-tags`.

Still open and untouched: `CRON-003`, `20260910-0555-dedupe-issue-log-dir`, `20261013-0538-bkd-log-rotation`,
`20261013-0614-incremental-chat-messages`, `20261013-0726-workspace-side-panel`,
`20261106-0600-dev-hot-reload-pid-lock`, `20261112-1106-workspace-check-symlinks`.

## 2026-11-12 12:50 [progress]

One-click cron history cleanup (CRON-003, PLAN-015, approved 2026-11-12 after sitting in draft since 2026-08-21).
`DELETE /api/cron/history` hard-deletes soft-deleted cron jobs with all their logs and clears the finished logs of
the remaining jobs in one transaction; running logs of remaining jobs stay. A deleted built-in job's row was the
only thing keeping startup from seeding it again, so its name is first recorded in `appSettings`
(`cron:suppressedDefaults`) and `ensureDefaultJobs()` skips those names. The cron page has a "Clean up history"
button with a destructive confirmation and a toast reporting both counts. No `VACUUM`: it would require rebuilding
the message search index for two small tables. The cron delete confirmation used to say the job's logs are kept,
which was not true (they were unreadable and purged daily); it now points at the cleanup.

## 2026-11-12 23:20 [progress]

The remaining open tasks, done in one pass. Their detail files are deleted with this entry as the record; the index
lines are `[d]`.

- `20261013-0538-bkd-log-rotation`: `data/logs/bkd.log` had no size limit (73 GB seen on a dev machine).
  `log-rotation.ts` is a synchronous append stream that renames the file to `.1` once a write would pass 50 MB and
  keeps 5 rotated files. `data/**` is in the ESLint ignores. Pitfall: an oversized log from before the change is
  rotated once to `bkd.log.1` and only disappears after five more rotations; delete it by hand to reclaim the space.
- `20261106-0600-dev-hot-reload-pid-lock`: `bun --hot` re-evaluates `server-main.ts` in the same process, and
  `acquirePidLock()` exited on finding its own pid in the lock. A lock holding the current pid is now rewritten.
- `20261112-1106-workspace-check-symlinks`: `isInsideWorkspace()` compares real paths (nearest existing ancestor
  for a directory that does not exist yet), so a symlink inside the workspace pointing out of it is refused, and a
  workspace root that is itself a symlink still works. A project whose directory is such a symlink can no longer
  execute or open in the file manager.
- [BUG] found by the slower check: the auto-execute failure path wrote `sessionStatus: 'failed'` without dropping
  the cached issue row, so a read that had cached `pending` kept returning it for the cache TTL. It now goes
  through `updateIssueSession()`.
- `20261013-0614-incremental-chat-messages`: `useChatMessages` regrouped every loaded entry on each SSE event and
  produced new message objects each time. `ChatMessageBuilder` records checkpoints (a user or assistant message
  that no tool call, subagent, turn duration or command output links across) and regroups from the last one before
  the first changed entry. Measured on 28,000 entries: 200 appends take 22 ms instead of 1,344 ms and 99.97% of
  the message objects are reused. A randomized test keeps it equal to `rebuildMessages()`.
- `20260910-0555-dedupe-issue-log-dir`: `ISSUE_LOG_DIR` is exported once from `root.ts`.
- `20261013-0726-workspace-side-panel` closed as superseded by the file manager rollout.
- `PLAN-015` and `CRON-003` (cron history cleanup, shipped in v0.3.40) detail files deleted.

## 2026-11-13 00:10 [decision]

Tracking IDs are out of the code. Comments and test titles cited task and audit IDs (`ENG-NNN`, `SEC-NNN`,
`SES-NNN`, `UI-NNN`, one timestamped task id) in 64 places, against the rule that a comment describes what the code
does and carries no task or plan reference. Each now states the behaviour alone. The same `ENG` references are
gone from `CLAUDE.md`; `SEC-NNN` remains in `docs/api/` and `CLAUDE.md`, where it points at
`docs/audit/security-audit.md`.

With nothing citing them, the 27 completed task files kept on 2026-11-12 are deleted (`ENG-009` – `ENG-012`,
`ENG-015` – `ENG-019`, `ENG-022` – `ENG-024`, `ENG-026`, `ENG-028` – `ENG-036`, `SES-001`, `SES-002`, `UI-004`,
`UI-006`, `20260912-1920-project-tags`); their index lines are `[d]`. `docs/task/` now holds the index only.

## 2026-11-13 03:20 [BUG-P1]

Two fixes from the review of the UI polish pull request, before it merged.

- Notes editor: typing in a note longer than the panel moved the view so the caret line landed at the bottom
  edge (a jump of up to a screen). The auto-height textarea is collapsed to be measured, and that clamped the
  surrounding ScrollArea's scroll position; the position is now saved and put back.
- Slash-command menu: the Enter that ends an IME composition was only recognised through `isComposing`. It now
  uses `isImeComposing()`, which also covers Safari's `keyCode` 229.


## 2026-11-21 12:00 [progress]

Completed `20261121-1141-virtual-engine-oauth-models`: a `claude-code` virtual engine with
`CLAUDE_CODE_OAUTH_TOKEN` and no base URL lists models from the Anthropic `/v1/models` API (OAuth beta header), and
the token counts as the engine's own credentials. Not yet checked against a live subscription token.

## 2026-11-24 08:55 [progress]

Vendored file manager updated from upstream v1.0.0 to v1.1.0 (`aa082c5`, task
20261124-0840-filemanager-upstream-v1-1-0). The local trees matched v1.0.0, so the changed registry files were
re-copied as they are: `plugins/markdown-view.tsx` and `react/{labels,manager-overlays,manager-shared,path-bar,
plugins,preview-dialog,preview-pane,previewers,shell-parts,use-view-state,workspace-shell}`, plus the new
`react/source-preview.tsx`. Upstream changes: search in the workspace header sits behind an icon (quick open stays
on Ctrl/Cmd+P), long paths fold their middle into a `…` menu, headers under 760px fold the folder toolbar into the
More menu, and the Markdown preview builds on `SourcePreview` (source, rendered, or side by side; the rendered
pane's attribute is now `data-fm-rendered`). The new `fm-plugin-mermaid` is vendored and enabled in
`WorkspaceFiles` and `SkillFiles`: `.mmd` / `.mermaid` files open as diagrams and ```` ```mermaid ```` blocks render
in the Markdown preview; it adds the `mermaid` dependency, loaded with the first diagram. The API-side tree did not
change.

## 2026-11-24 10:20 [progress]

Vendored file manager updated from upstream v1.1.0 to v1.1.1 (`1ff6d4d`, task
20261124-0840-filemanager-upstream-v1-1-0): `plugins/mermaid-view.tsx` re-copied and the new
`plugins/mermaid-render.ts` added. Each mermaid `initialize()` + `render()` pair now runs alone, so a Markdown file
with several ```` ```mermaid ```` blocks (or a theme switch) no longer leaves diagrams blank. Upstream's
`mermaid-render.test.ts` is not a registry file and is not vendored.

## 2026-11-25 08:05 [BUG-P1]

Completed `20261125-0752-models-no-live-probe`: once the 10-minute memory cache expired, `getDetectedEngineModels()`
spawned the engine CLI instead of reading the stored probe results. Every execute, follow-up and restart resolves
the model twice, so after an idle period each run started extra `claude -p` processes next to the real one. They
share `~/.claude/.credentials.json` and race the rotating OAuth refresh token, which logged the CLI out. A cache
miss now goes through `getEngineDiscovery()` (memory → DB → deduplicated probe).

## 2026-11-25 22:40 [progress]

Completed `20261125-2209-codex-models-spawn-error`.

- `CodexExecutor.getModels()` returns `[]` when no `codex` binary is found instead of
  spawning `npx -y @openai/codex app-server`, matching the other executors. A BKD under
  launchd without `npx` on `PATH` logged `codex_get_models_failed` on every probe.
- `spawnNode()`: when the executable cannot be started (`child.pid` undefined), stdout and
  stderr now fail with the spawn error (`Executable not found in $PATH: "…"`) instead of the
  `AbortError` produced by `Readable.toWeb()` on Bun's already-destroyed stdio.
- [pitfall] Under `bun test`, `expect(promise).rejects` on Bun's spawn `SystemError` reports an
  unhandled error and fails the test; catch the rejection and assert on the error instead.

## 2026-12-31 00:10 [BUG-P1]

Fixed premature review and completion notifications during [Codex and Claude continuations](plan/20261229-2256-engine-turn-continuity.md).

- Codex filters stale and foreign turn completions before changing the interrupt target or accounting for a turn.
- Claude tracks session activity, pending sends, numbered results and non-ambient background tasks. Silent turns receive liveness checks. A timer can no longer mark live background work successful.
- Resumed activity invalidates earlier settlement callbacks. A replaced process cannot move the issue to review on exit. Pending messages survive a clean exit before the last idle signal.
- Verified with local CLI fixtures, API regressions and `bun run check` on Bun 1.4.2.

## 2027-01-01 11:46 [feature]

Added [Antigravity CLI support](plan/20270101-1136-antigravity-cli.md) for engine discovery, issue execution, and follow-ups.
