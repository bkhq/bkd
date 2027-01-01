# 20270101-1136-antigravity-cli Support Antigravity CLI

- **status**: completed
- **createdAt**: 2027-01-01 11:36
- **approvedAt**: 2027-01-01 11:36
- **relatedTask**: 20270101-1136-antigravity-cli

## Context

The engine registry does not include `agy`. Existing installations can also have a persisted engine list that predates the new executor.

## Proposal

Register Antigravity and use the [headless NDJSON protocol](https://antigravity.google/docs/cli/headless/). Run one process per turn and resume by the conversation ID reported by the CLI. Probe the executable, cached sign-in status, and model catalog.

## Risks

A generated conversation ID arrives after the process starts. Save it before the next turn and exercise both errors before initialization and queued input with a CLI fixture.

## Scope

Engine discovery, issue execution, profile registration, usage, and focused regression coverage.

## Alternatives

A persistent CLI process would need live prompt dispatch and its own idle and interruption handling. One process per turn reuses BKD's existing headless lifecycle.

## Annotations

The request authorized implementation and an upstream pull request.

## Verification

- `bun run check` passed with Bun 1.4.2.
- A local CLI fixture exercised the issue API end to end, including discovery from a per-user install path, the generated conversation ID, queued resume, token usage, and an error before initialization.
- Installed Antigravity CLI 1.6.7 passed executable and login discovery. A successful live model turn was unavailable because the account failed Google's eligibility check.
- PR review follow-up: active response and tool steps refresh the stall timer without emitting partial chat logs. Regression tests verify both active step types.
