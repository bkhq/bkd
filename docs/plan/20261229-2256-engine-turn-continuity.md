# 20261229-2256-engine-turn-continuity Keep active Codex and Claude turns out of review

- **status**: completed
- **createdAt**: 2026-12-29 22:56
- **approvedAt**: 2026-12-30 23:53
- **relatedTask**: 20261229-2253-engine-turn-continuity

## Context

BKD should move an issue to review when work has stopped and a person can act on the result. A reusable idle session can still accept follow-ups. The board transition is independent of the Codex review tool. No production session data was used in this audit.

The in-process replay used the current normalizers, stream consumer, lifecycle hooks, an isolated SQLite database and a listener for `done`. It withheld the final completion, then checked the stored state and event count. Two single-turn controls settled normally. These sequences all produced `review/completed` and one premature `done`.

| Input before the real completion | First observation in review | Cause |
| --- | --- | --- |
| Claude background fixture through its second `init` | 6.4 s | The held completion leaves `turnSettled=false`. The restart guard skips it, so the 3 s drain timer releases the previous result and the 3 s settle timer moves the issue. |
| Claude result with a positive `queued_turn_count`, or result followed by `running` | 3.3 s | The normalizer ignores queued work and drops non-idle session state. |
| Codex A completes, then B starts on the same thread | 3.3 s | The normalizer emits `turn_started`, but only `init` is recognized as a restart. |
| Codex B starts, then a late A completion or a different thread's completion arrives | 3.3 s | Neither the protocol handler nor the downstream lifecycle checks ownership before treating a completion as terminal. |

The observations establish handling of these inputs. They do not measure their frequency in deployed sessions. The background fixture comes from Claude Code 2.1.251. The other traces are synthetic. Existing tests check the fixture's parsed events and the timers separately. They do not hold the next turn open across both timers.

Verified the installed versions against the registry and checked the following contracts.

- [Codex app-server](https://learn.chatgpt.com/docs/app-server), 0.180.0 generated bindings. Turn notifications carry `threadId` and `turn.id`. A terminal status is completed, interrupted or failed. Thread activity includes approval and input waits. Cold continuation uses `thread/resume` with `excludeTurns` and the existing settings. Live idle input uses `turn/start`.
- [Claude Code Agent SDK](https://code.claude.com/docs/en/agent-sdk/typescript), CLI 2.1.358 and SDK 0.3.358. Result and idle can arrive in either order. A positive queue count indicates more input. Zero does not exclude system work. Background events are full snapshots and may include ambient tasks. BKD already keeps stream-json stdin open and uses [resume](https://code.claude.com/docs/en/agent-sdk/sessions) when it needs a replacement process.

### Pre-fix CLI checks

Used isolated home directories and local HTTP fixtures for model responses. No external model request, project transcript or deployed database was needed. Same-process input and cold resume both worked for both CLIs, including a stable ID on resume. The Codex host reported missing bubblewrap. The Codex checks only exercised text turns.

- **Claude Code 2.1.358, default stream settings**. Fed real CLI stdout into the BKD consumer and lifecycle hooks, with the final model response delayed by 7.2 s. A background `sleep 2` produced this sequence.

  | Elapsed | Event |
  | --- | --- |
  | 0.292 s | Live background tasks increased to one. |
  | 0.455 s | First result, queue count zero. |
  | 2.301 s | Task notification and empty background snapshot. |
  | 2.310 s | New `init` on the same process. |
  | 8.312 s | BKD emitted `done` with the row already in `review/completed`. |
  | 9.520 s | The CLI finally produced the continuation result. |

  In `issue/lifecycle/turn-completion.ts`, the hold at line 45 returns before `TURN_COMPLETED`. The guard at line 360 then rejects the restart, leaving the drain callback at line 323 armed. The resulting delayed callback reaches `autoMoveToReview` at line 258. A separate run with `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS=1` emitted idle with the local shell task still live and running immediately before the second init. BKD does not enable these events by default. Even with events enabled, the background snapshot still matters.
- **Codex 0.180.0**. Observed `active → turn/started → idle → turn/completed` for two live turns. On resume the initial idle notification preceded the resume response. Treat idle as context. In a separate replay through `CodexProtocolHandler`, the handler still held B as its current turn when BKD moved the issue to review after A completed and B started. Injecting a late A completion or another thread's completion while B was active also cleared B as the interrupt target. Check the completion ID before clearing the interrupt target in `executors/codex/protocol.ts` or processing the result downstream. `issue/streams/classification.ts` currently recognizes only `init` for restarts. Explicit BKD follow-ups already dispatch `START_TURN` in `issue/user-message.ts`. This gap concerns starts observed through the protocol alone.
- **Long silences**. For a live Claude process without keep-alive, `issue/gc.ts` sends an interrupt after the three-minute silence threshold and a further two-minute grace, subject to the sweep interval. The local CLI returned `error_during_execution` and idle on this request. [Claude's interrupt contract](https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode) confirms that this ends a response. Codex already skips this probe. A separate ten-minute cap in `issue/constants.ts` can release a Claude hold even if work is still live.
- **Existing tests**. All 216 tests in the seven focused files passed under Bun 1.5.0. These cover Claude background turns, normalizers and subagents, Codex protocol and normalization, turn completion and stall detection.

## Proposal

1. Reproduce the failing timelines in Bun tests before changing behavior. Include queued BKD inputs, duplicate signals, user cancellation, exit and genuine terminal controls.
2. Scope Codex turn changes to the attached thread and current turn before mutating protocol state or forwarding completion. Recognize follow-on starts and ongoing activity, including waiting states. Keep compatible behavior for older payloads and terminal failures.
3. Request Claude session-state events by default and handle repeated states. Treat results, state changes, queue counts and non-ambient background snapshots as related signals. Do not let a late idle close the next prompt. Clear a withheld completion on an automatic restart. Preserve usage accounting and prevent a notification-only result from ending unrelated work.
4. In the shared lifecycle invalidate stale asynchronous settlement and timers when a continuation starts. Guard board updates and terminal events against reactivation. Only undo automatic review. Keep normal completion, manual board changes, explicit cancellation, pending-message delivery and same-session resume intact. Replace automatic Claude interrupt probes with non-destructive liveness checks. Preserve recovery for dead processes and avoid declaring success from a timer while work is confirmed live.
5. Update lifecycle documentation and verify focused tests and `bun run check`.

The intended decision for a delayed callback is equivalent to the following check.

```ts
if (turnAtCompletion !== currentTurn || workIsActive) return
```

## Risks

Out-of-order signals and legacy CLIs with missing state messages could leave a turn stuck. Verify result-only, idle fallback, failed and interrupted turns, and cleanup on process exit. Do not replay an input when its delivery is uncertain. Distinguish an idle live process from a running turn.

## Scope

API engine adapters, issue stream classification, lifecycle and associated state, recovery checks, tests and engine documentation. Keep the existing queue policy and session IDs. No database migration, public route, frontend, permissions or dependency change is planned.

## Alternatives

Increasing the grace window only delays the failure on long continuations. Waiting for process exit would leave idle, reusable sessions in working. Prefer turn identity and activity signals with bounded recovery for missing signals.

## Annotations

Approved on 2026-12-30. The implementation uses the identity of each settlement object to invalidate stale asynchronous work. A process being replaced relinquishes the issue before shutdown. A clean process exit also releases a held result through the normal pending-message path.

### Post-fix verification

Ran both CLI binaries against loopback model fixtures, with isolated home directories and databases. The real protocol handlers, normalizers and issue lifecycle processed the streams. Codex used text turns. Claude ran a two-second local background task. These are local timings, with no production traffic.

| CLI | Delayed second turn | Final result | Single `done` and `review/completed` |
| --- | --- | --- | --- |
| Claude Code 2.1.358 | `working/running`, no `done` at 8.824 s | 9.507 s | 12.513 s |
| Codex 0.180.0 | `working/running`, no `done` at 4.314 s | 5.380 s | 8.385 s |

The Bun regressions also exercise older result-only streams, both idle/result orders, duplicate results, wrong thread and turn IDs, subagent signals, cancellation, failure, manual board changes and process cleanup. Reaping an idle process no longer emits a second `done`.

### Local review

Reviewed the working tree against `350d1e3`, including the new turn tracker, lifecycle, persistence guards, tests and engine documentation. No blocking findings remain.

- The full `bun run check` passed on Bun 1.4.2 with 1,081 API tests passed, two skipped and 434 frontend tests passed. The skips cover a host without Codex and a previously disabled pending-message race. Two existing frontend lint warnings remain.
- Bun LCOV recorded hits on 228 of the 237 instrumented lines added to API source files (96.2%).
- On Bun 1.5.0 the eight focused suites passed all 250 tests with `--isolate`. Without isolation a global diagnostic module mock caused duplicate cron registration. Replacing it with a scoped spy and restoring it after the suite let the standard `bun run test:api` pass with 1,081 tests passed and the same two skips.
