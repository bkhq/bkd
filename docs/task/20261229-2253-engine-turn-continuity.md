# 20261229-2253-engine-turn-continuity Prevent premature review during Codex and Claude continuations

- **status**: completed
- **priority**: P1
- **owner**: codex/bkd-turns-20261229
- **createdAt**: 2026-12-29 22:53

## Description

Audit the transitions from working to review against current Codex app-server and Claude Code stream-json behavior. Preserve running turns, automatic continuations and queued follow-ups while retaining review on genuine idle completion and existing handling of user-directed stops.

## ActiveForm

Tracing turn completion and session continuation in the engine adapters and issue lifecycle.

## Dependencies

- **blocked by**: (none)
- **blocks**: (none)

## Notes

Check current CLI schemas, process exit, live follow-up and resume paths, and recovery timers.

Reproduced premature review and done events in isolated protocol replays. See the [investigation, proposal and verification](../plan/20261229-2256-engine-turn-continuity.md).

Verified both CLIs against local fixtures. Claude Code 2.1.358 emitted a continuation result after BKD had already sent done. Codex protocol replay reproduced premature review with B still active. The 216 existing focused tests passed.

Implementation approved on 2026-12-30. Added regression coverage for automatic continuation, queued messages, process replacement and silent turns. Tracking is file-only in this workspace.

- complete: Fixed premature review and verified both CLIs against isolated fixtures. Bun 1.4.2 passed bun run check. The API suite also passed on Bun 1.5.0.
