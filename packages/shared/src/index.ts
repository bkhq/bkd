// @bkd/shared — Types shared between @bkd/api and @bkd/frontend
// Re-exported from packages/shared for cross-workspace consumption.

export interface Project {
  id: string
  alias: string
  name: string
  description?: string
  directory?: string
  repositoryUrl?: string
  systemPrompt?: string
  envVars?: Record<string, string>
  /** Free-form classification tags; undefined when the project has none */
  tags?: string[]
  /** Per-project default engine; undefined = inherit global default */
  defaultEngine?: EngineType
  /** Per-project default model; undefined = inherit global default */
  defaultModel?: string
  sortOrder: string
  isArchived: boolean
  isGitRepo: boolean
  createdAt: string
  updatedAt: string
}

export type EngineType = 'claude-code' | 'codex' | 'grok' | 'cursor' | 'antigravity'

export interface PluginInfo { name: string, path: string }

export interface CategorizedCommands {
  commands: string[]
  agents: string[]
  plugins: PluginInfo[]
}
export type PermissionMode = 'auto' | 'supervised' | 'plan'
export type BusyAction = 'queue' | 'cancel'
export type SessionStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'
export type StatusId = 'todo' | 'working' | 'review' | 'done'

export interface StatusDefinition {
  id: StatusId
  name: string
  color: string
  sortOrder: number
}

export const STATUSES: StatusDefinition[] = [
  { id: 'todo', name: 'Todo', color: '#6b7280', sortOrder: 0 },
  { id: 'working', name: 'Working', color: '#3b82f6', sortOrder: 1 },
  { id: 'review', name: 'Review', color: '#f59e0b', sortOrder: 2 },
  { id: 'done', name: 'Done', color: '#22c55e', sortOrder: 3 },
]

export const STATUS_MAP = new Map<string, StatusDefinition>(STATUSES.map(s => [s.id, s]))

export const STATUS_IDS = STATUSES.map(s => s.id) as [StatusId, ...StatusId[]]

export const DEFAULT_STATUS_ID: StatusId = 'todo'

/** Reasoning effort passed to the claude-code CLI; other engines ignore it. */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type EffortLevel = typeof EFFORT_LEVELS[number]

export interface Issue {
  id: string
  projectId: string
  statusId: string
  issueNumber: number
  title: string
  tags: string[] | null
  sortOrder: string
  useWorktree: boolean
  isPinned: boolean
  keepAlive: boolean
  engineType: EngineType | null
  /** Virtual engine id when this issue runs a virtual engine; null otherwise. */
  engineProfileId: string | null
  sessionStatus: SessionStatus | null
  prompt: string | null
  externalSessionId: string | null
  model: string | null
  /** Reasoning effort; null = the CLI's (or virtual engine's) default. */
  effort: EffortLevel | null
  totalInputTokens: number
  totalOutputTokens: number
  totalCostUsd: string
  /** Live context usage (claude-code only); 0 when unknown */
  contextTokens: number
  contextWindow: number
  statusUpdatedAt: string
  createdAt: string
  updatedAt: string
}

export type ApiResponse<T> = { success: true, data: T } | { success: false, error: string }

export type LogEntryType =
  | 'user-message' |
  'assistant-message' |
  'tool-use' |
  'system-message' |
  'error-message' |
  'thinking' |
  'loading' |
  'token-usage'
export type CommandCategory = 'read' | 'search' | 'edit' | 'fetch' | 'other'

export interface FileChange {
  oldText: string
  newText: string
}

// ── Local engine sessions (recorded outside BKD) ──────────

export interface LocalSession {
  engine: 'claude-code' | 'codex'
  sessionId: string
  /** Working directory the session ran in — decides whether resume will work */
  cwd: string
  title: string
  startedAt?: string
  lastActiveAt: string
  sizeBytes: number
  gitBranch?: string
  cliVersion?: string
  model?: string
  /** Set when the session is already bound to a BKD issue */
  managedByIssueId?: string
  managedByProjectId?: string
  /** Project whose directory equals the session cwd, when one exists */
  matchedProjectId?: string
}

export interface LocalSessionListResponse {
  sessions: LocalSession[]
  total: number
  hasMore: boolean
}

export interface LocalSessionPreview {
  session: LocalSession
  entries: NormalizedLogEntry[]
  totalEntries: number
}

export interface DeleteLocalSessionsRequest {
  sessions: Array<{ engine: 'claude-code' | 'codex', sessionId: string }>
}

export interface DeleteLocalSessionsResult {
  deleted: string[]
  /** Sessions left in place, with the reason — a bulk delete never fails wholesale */
  failed: Array<{ sessionId: string, error: string }>
}

export interface ImportSessionRequest {
  engine: 'claude-code' | 'codex'
  sessionId: string
  title?: string
  statusId?: 'todo' | 'working' | 'review' | 'done'
  /** false imports only the session link, leaving the chat empty */
  importLogs?: boolean
}

export interface ImportSessionResult {
  issue: Issue
  importedEntries: number
  droppedEntries: number
  /** false when the session ran outside the project directory */
  cwdMatches: boolean
}

/** Attribution for a turn forwarded from a subagent (Agent/Task tool). */
export interface SubagentAttribution {
  /** `parent_tool_use_id` — the tool call that dispatched the subagent */
  toolCallId: string
  /** `subagent_type`, e.g. `general-purpose` */
  type?: string
  /** Task description given at dispatch */
  description?: string
}

export interface TaskPlanItem {
  content: string
  status: string
  activeForm?: string
}

export interface UserQuestionOption {
  label: string
  description?: string
  recommended?: boolean
}

export interface UserQuestionItem {
  question: string
  options?: UserQuestionOption[]
  multiSelect?: boolean
}

export type ToolAction =
  | { kind: 'file-read', path: string } |
  { kind: 'file-edit', path: string, changes?: FileChange[] } |
  {
    kind: 'command-run'
    command: string
    result?: string
    category?: CommandCategory
  } |
  { kind: 'search', query: string } |
  { kind: 'web-fetch', url: string } |
  {
    kind: 'agent'
    subagentType?: string
    description?: string
    prompt?: string
    model?: string
    runInBackground?: boolean
    isolation?: string
    name?: string
  } |
  { kind: 'task-plan', items: TaskPlanItem[] } |
  {
    kind: 'user-question'
    questions: UserQuestionItem[]
    recommendedIndex?: number
  } |
  { kind: 'tool', toolName: string, arguments?: unknown, result?: unknown } |
  { kind: 'other', description: string }

export interface ToolDetail {
  kind: string
  toolName: string
  toolCallId?: string
  isResult: boolean
  raw?: Record<string, unknown>
}

/**
 * Who sent a follow-up that is not the user's own message, stored as
 * `metadata.sender` on its `user-message`. Absent means the user.
 */
export type FollowUpSender =
  | { kind: 'agent', projectId: string, issueId: string }
  | { kind: 'system', via: 'message' | 'cron' }

export interface NormalizedLogEntry {
  messageId?: string
  replyToMessageId?: string
  timestamp?: string
  turnIndex?: number
  entryType: LogEntryType
  content: string
  metadata?: Record<string, unknown>
  toolAction?: ToolAction
  toolDetail?: ToolDetail
}

// ── ChatMessage (rebuilt from NormalizedLogEntry[]) ───────

export interface AttachmentMeta {
  id: string
  name: string
  mimeType: string
  size: number
}

export interface ToolGroupItem {
  /** The tool invocation entry (isResult: false) */
  action: NormalizedLogEntry
  /** The matching tool result entry, if available */
  result: NormalizedLogEntry | null
  /** Activity forwarded from the subagent this tool call dispatched */
  subagent?: SubagentThread
}

/** One step inside a subagent thread, in emission order. */
export type SubagentItem =
  | { kind: 'tool', item: ToolGroupItem }
  | { kind: 'text', entry: NormalizedLogEntry }
  | { kind: 'thinking', entry: NormalizedLogEntry }

/**
 * Everything a single subagent did, reconstructed from turns tagged with
 * `metadata.subagent` plus the `task_*` lifecycle events for the same tool call.
 */
export interface SubagentThread {
  /** The Agent/Task tool call that dispatched this subagent */
  toolCallId: string
  type?: string
  description?: string
  status?: 'running' | 'completed' | 'failed'
  /** Tool the subagent was last seen running (from task_progress) */
  lastToolName?: string
  toolUses?: number
  totalTokens?: number
  durationMs?: number
  /** Result summary reported by task_notification */
  summary?: string
  items: SubagentItem[]
}

export interface UserChatMessage {
  type: 'user'
  id: string
  entry: NormalizedLogEntry
  attachments: AttachmentMeta[]
  status: 'normal' | 'pending' | 'done' | 'command'
  commandOutput?: NormalizedLogEntry
}

export interface AssistantChatMessage {
  type: 'assistant'
  id: string
  entry: NormalizedLogEntry
  durationMs?: number
}

export interface ToolGroupChatMessage {
  type: 'tool-group'
  id: string
  /** Paired tool call items in this group */
  items: ToolGroupItem[]
  /** Count by tool kind: { 'file-read': 3, 'file-edit': 2, ... } */
  stats: Record<string, number>
  /** Total operations (including hidden) */
  count: number
  /** Number of operations hidden by write filter rules */
  hiddenCount: number
  /** Thinking/description text absorbed from the preceding thinking entry */
  description?: string
  /** True when this group is the last in the message list and may still receive new tool calls */
  isActive?: boolean
}

export interface TaskPlanChatMessage {
  type: 'task-plan'
  id: string
  entry: NormalizedLogEntry
  todos: Array<{ content: string, status: string, activeForm?: string }>
  completedCount: number
}

export interface ThinkingChatMessage {
  type: 'thinking'
  id: string
  entry: NormalizedLogEntry
}

export interface SystemChatMessage {
  type: 'system'
  id: string
  entry: NormalizedLogEntry
  subtype: string
}

export interface ErrorChatMessage {
  type: 'error'
  id: string
  entry: NormalizedLogEntry
}

export type ChatMessage =
  | UserChatMessage |
  AssistantChatMessage |
  ToolGroupChatMessage |
  TaskPlanChatMessage |
  ThinkingChatMessage |
  SystemChatMessage |
  ErrorChatMessage

// ── Tool Progress (lightweight real-time SSE event) ──────

export interface ToolProgressEntry {
  toolName: string
  toolKind: string
  path?: string
  command?: string
}

export interface ToolProgressEvent {
  issueId: string
  executionId: string
  /** Accumulated tool calls in the current group so far */
  items: ToolProgressEntry[]
  stats: Record<string, number>
  count: number
}

export interface ToolGroupEvent {
  issueId: string
  executionId: string
  /** The completed tool group as a ChatMessage */
  message: ToolGroupChatMessage
}

export interface ExecuteIssueRequest {
  engineType: EngineType
  prompt: string
  model?: string
  permissionMode?: PermissionMode
}

export interface ExecuteIssueResponse {
  executionId?: string
  issueId: string
  messageId?: string
  queued?: boolean
}

export interface IssueLogsResponse {
  issue: Issue
  logs: NormalizedLogEntry[]
  hasMore: boolean
  nextCursor: string | null
}

/** One chat turn: a user message and the start of the first reply after it. */
export interface IssueTurnSummary {
  messageId: string
  userText: string
  replyText: string
  /** Visible log entries from this turn's message to the newest one */
  entriesSince: number
}

export interface IssueTurnsResponse {
  turns: IssueTurnSummary[]
}

/** One issue whose chat messages match a search query. */
export interface IssueSearchHit {
  issue: Issue
  matchCount: number
  /** Plain-text excerpt around the first match in the best message */
  snippet: string
  logId: string
  turnIndex: number
}

export interface IssueChangedFile {
  path: string
  status: string
  type: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'unknown'
  staged: boolean
  unstaged: boolean
  additions?: number
  deletions?: number
  /** true when the file exceeds the large-file threshold (20 MB) */
  oversized?: boolean
  /** human-readable file size (only set when oversized) */
  sizeDisplay?: string
}

export interface IssueChangesResponse {
  /** Absent when the project has no directory configured. */
  root?: string
  /** The issue runs in a worktree that does not exist now (not created yet, or cleaned up; its next run creates it). `root` is then the project root. */
  worktreeMissing?: boolean
  gitRepo: boolean
  files: IssueChangedFile[]
  additions: number
  deletions: number
  /** true when git status timed out (e.g. very large repo or slow disk) */
  timedOut?: boolean
}

export interface IssueFilePatchResponse {
  path: string
  patch: string
  oldText?: string
  newText?: string
  truncated: boolean
  type?: IssueChangedFile['type']
  status?: string
  /** true when the file exceeds the large-file threshold */
  oversized?: boolean
  /** human-readable file size (only set when oversized) */
  sizeDisplay?: string
}

export interface EngineAvailability {
  engineType: EngineType
  installed: boolean
  executable?: boolean
  version?: string
  binaryPath?: string
  authStatus: 'authenticated' | 'unauthenticated' | 'unknown'
  error?: string
}

/** Engines whose CLI updates itself with `<cli> update`, offered in Settings. */
export const UPDATABLE_ENGINES: EngineType[] = ['claude-code', 'codex']

export interface EngineUpdate {
  id: string
  engineType: EngineType
  status: 'running' | 'succeeded' | 'failed'
  /** Updater output lines, newest last (capped). */
  output: string[]
  error: string | null
  fromVersion: string | null
  toVersion: string | null
  startedAt: string
  finishedAt: string | null
}

export interface EngineModel {
  id: string
  name: string
  isDefault?: boolean
  /** A user-defined model (see ModelConfig.baseModel), not reported by the engine. */
  custom?: boolean
}

/**
 * Per-model settings for a real engine. Without `baseModel` it overlays the
 * detected model with the same id; with `baseModel` it defines a custom model
 * that runs the engine with that model id.
 */
export interface ModelConfig {
  id: string
  name?: string
  baseModel?: string
  envVars: Record<string, string>
}

export interface EngineDiscoveryResult {
  engines: EngineAvailability[]
  models: Record<string, EngineModel[]>
}

export interface EngineProfile {
  engineType: EngineType
  name: string
  baseCommand: string
  protocol: string
  capabilities: string[]
  defaultModel?: string
  permissionPolicy: string
}

/**
 * A virtual engine reuses a real executor (its `baseEngine`) but injects a
 * preset set of environment variables, so e.g. Claude Code can be pointed at a
 * third-party Anthropic-compatible backend. Persisted in app settings.
 */
export interface VirtualEngine {
  id: string
  name: string
  baseEngine: EngineType
  /** Provider base URL → injected as ANTHROPIC_BASE_URL and used for model discovery. */
  baseUrl?: string
  /** Provider token → injected as ANTHROPIC_AUTH_TOKEN and used for model discovery. */
  authToken?: string
  /** Optional fallback default model when discovery is unavailable. */
  model?: string
  /** Advanced extra env vars merged into the engine process. */
  envVars: Record<string, string>
}

export interface EngineSettings {
  defaultEngine: string | null
  engines: Record<string, { defaultModel?: string, hiddenModels?: string[] }>
}

export interface ProbeResult {
  engines: EngineAvailability[]
  models: Record<string, EngineModel[]>
  duration: number
}

/** A single rate-limit window in the Claude subscription usage panel. */
export interface ClaudeUsageWindow {
  /** Percentage of the window consumed (0–100). */
  usedPercentage: number
  /** ISO timestamp when the window resets, if known. */
  resetsAt: string | null
}

/** A model-scoped weekly rate-limit window (e.g. Fable). */
export interface ClaudeUsageModelWindow extends ClaudeUsageWindow {
  /** Upstream model display name, e.g. "Fable". */
  model: string
}

/**
 * Claude subscription rate-limit utilization (the TUI `/usage` panel).
 * `available: false` carries a reason for the unavailable state.
 */
export interface ClaudeUsage {
  available: boolean
  reason?: 'no_credentials' | 'api_key_mode' | 'token_expired' | 'upstream_error'
  /** 5-hour session window (may be absent even when available). */
  fiveHour?: ClaudeUsageWindow | null
  /** 7-day window. */
  sevenDay?: ClaudeUsageWindow | null
  /** Model-scoped weekly windows from the upstream `limits` array. */
  modelWindows?: ClaudeUsageModelWindow[]
}

/** A Codex rate-limit window from the app-server `RateLimitSnapshot`. */
export interface CodexUsageWindow {
  /** Percentage of the window consumed (0–100). */
  usedPercentage: number
  /** Window length in minutes (e.g. 300 for 5 hours), if known. */
  windowMinutes: number | null
  /** ISO timestamp when the window resets, if known. */
  resetsAt: string | null
}

/**
 * Codex subscription rate-limit utilization (the TUI `/status` panel).
 * `available: false` carries a reason for the unavailable state.
 */
export interface CodexUsage {
  available: boolean
  reason?: 'not_installed' | 'unauthenticated' | 'unsupported' | 'upstream_error'
  /** Shorter rate-limit window (may be absent even when available). */
  primary?: CodexUsageWindow | null
  /** Longer rate-limit window. */
  secondary?: CodexUsageWindow | null
  /** Plan label reported by the backend, e.g. "pro". */
  planType?: string | null
}

// ── Event Bus ────────────────────────────────────────────

export interface ChangesSummary {
  issueId: string
  fileCount: number
  additions: number
  deletions: number
}

/** SSE wire format — what the frontend receives via EventSource. */
export interface SSEEventMap {
  'log': { issueId: string, entry: NormalizedLogEntry }
  'log-updated': { issueId: string, entry: NormalizedLogEntry }
  'log-removed': { issueId: string, messageIds: string[] }
  'tool-progress': ToolProgressEvent
  'tool-group': ToolGroupEvent
  'state': { issueId: string, executionId: string, state: string }
  'done': { issueId: string, finalStatus: string }
  'issue-updated': { issueId: string, changes: Record<string, unknown> }
  'changes-summary': ChangesSummary
  'context-usage': ContextUsageEvent
  'message-updated': { id: string, kind: MessageKind, expects: MessageExpects, status: MessageStatus, campaignId: string | null }
  'browser-notification': BrowserNotificationEvent
  'heartbeat': { ts: string }
}

export interface ContextUsageEvent {
  issueId: string
  contextTokens: number
  contextWindow: number
}

/** Internal bus format — superset of SSEEventMap, carries engine context. */
export interface AppEventMap {
  'log': {
    issueId: string
    executionId: string
    entry: NormalizedLogEntry
    streaming: boolean
  }
  'log-updated': { issueId: string, entry: NormalizedLogEntry }
  'log-removed': { issueId: string, messageIds: string[] }
  'state': { issueId: string, executionId: string, state: string }
  'done': { issueId: string, executionId: string, finalStatus: string }
  'issue-updated': { issueId: string, changes: Record<string, unknown> }
  'changes-summary': ChangesSummary
  'context-usage': { issueId: string, contextTokens: number, contextWindow: number }
  'message-updated': SSEEventMap['message-updated']
  'browser-notification': BrowserNotificationEvent
  'heartbeat': { ts: string }
}

// ── File Editor ──────────────────────────────────────────

export interface FileContent {
  path: string
  type: 'file'
  content: string
  size: number
  isTruncated: boolean
  isBinary: boolean
  /** mtime (ISO) of the version returned; send it back to save without clobbering. */
  modifiedAt: string
}

// ── Process Manager ─────────────────────────────────────

export interface ProcessInfo {
  executionId: string
  issueId: string
  issueTitle: string
  issueNumber: number
  projectId: string
  projectAlias: string
  projectName: string
  engineType: string
  processState: string
  model: string | null
  startedAt: string
  turnInFlight: boolean
  spawnCommand: string | null
  lastIdleAt: string | null
  pid: number | null
}

export interface ProjectProcessesResponse {
  processes: ProcessInfo[]
}

// ── Webhooks ─────────────────────────────────────────────

export type WebhookEventType =
  | 'issue.created'
  | 'issue.updated'
  | 'issue.deleted'
  | 'issue.status.todo'
  | 'issue.status.working'
  | 'issue.status.review'
  | 'issue.status.done'
  | 'session.started'
  | 'session.completed'
  | 'session.failed'
  | 'decision.opened'
  | 'decision.decided'
  | 'decision.applied'
  | 'decision.withdrawn'
  | 'decision.closed'
  | 'message.sent'
  | 'message.replied'
  | 'message.applied'
  | 'message.withdrawn'
  | 'message.closed'
  | 'issue.status_changed' // legacy — kept for backwards compat with existing DB records

/** Event types grouped by category for UI display. */
export const WEBHOOK_EVENT_GROUPS: { category: string, events: WebhookEventType[] }[] = [
  {
    category: 'issue',
    events: ['issue.created', 'issue.updated', 'issue.deleted'],
  },
  {
    category: 'status',
    events: ['issue.status.todo', 'issue.status.working', 'issue.status.review', 'issue.status.done'],
  },
  {
    category: 'session',
    events: ['session.started', 'session.completed', 'session.failed'],
  },
  {
    category: 'decision',
    events: ['decision.opened', 'decision.decided', 'decision.applied', 'decision.withdrawn', 'decision.closed'],
  },
  {
    category: 'message',
    events: ['message.sent', 'message.replied', 'message.applied', 'message.withdrawn', 'message.closed'],
  },
]

export const WEBHOOK_EVENT_TYPES: WebhookEventType[] = WEBHOOK_EVENT_GROUPS.flatMap(g => g.events)

export type NotificationChannel = 'webhook' | 'telegram' | 'browser'

export const NOTIFICATION_CHANNELS: NotificationChannel[] = ['webhook', 'telegram', 'browser']

/** A browser-channel delivery, pushed over SSE and shown by every open tab that has notification permission. */
export interface BrowserNotificationEvent {
  webhookId: string
  event: WebhookEventType
  title: string
  projectName: string | null
  projectId: string | null
  issueId: string | null
  messageId: string | null
}

export interface Webhook {
  id: string
  channel: NotificationChannel
  url: string
  secret: string | null
  events: WebhookEventType[]
  isActive: boolean
  /** Telegram only: messages awaiting a reply are posted to the chat and can be answered there. */
  interactive: boolean
  createdAt: string
  updatedAt: string
}

export interface WebhookDelivery {
  id: string
  webhookId: string
  event: WebhookEventType
  payload: string
  statusCode: number | null
  response: string | null
  success: boolean
  duration: number | null
  createdAt: string
}

// ── Notes ───────────────────────────────────────────────

export interface Note {
  id: string
  title: string
  content: string
  isPinned: boolean
  createdAt: string
  updatedAt: string
}

// ── Skills ──────────────────────────────────────────────

/** Where a skill directory lives: the shared `.agents/skills` store or a real dir in `.claude/skills`. */
export type SkillLocation = 'global-agents' | 'global-claude' | 'project-agents' | 'project-claude'
export type SkillAgent = 'claude-code' | 'codex'

export interface SkillInfo {
  location: SkillLocation
  scope: 'global' | 'project'
  name: string
  description: string
  path: string
  /** Installed by the `skills` CLI (tracked in its lock); read-only because updates overwrite it. */
  managed: boolean
  source: string | null
  sourceUrl: string | null
  /** Folder of the skill inside its source repository ('' = repository root); null when unknown. */
  sourcePath: string | null
  /** Branch or tag it was installed from; null for the default branch. */
  sourceRef: string | null
  updatedAt: string | null
  /** Agents that read this skill. */
  agents: SkillAgent[]
}

/** Installed skill vs its source on GitHub. */
export interface SkillUpdateStatus {
  location: SkillLocation
  name: string
  /** `removed`: the folder is gone from the source repo; `unknown`: the source could not be read. */
  status: 'latest' | 'update' | 'removed' | 'unknown'
}

export interface SkillUploadResult {
  created: SkillInfo[]
  /** Names that already exist; uploads never overwrite. */
  conflicts: string[]
  skipped: { path: string, reason: string }[]
}

export type SkillsOperationKind = 'preview' | 'add' | 'update' | 'remove'

/** One run of the `skills` CLI started from BKD (install, update, uninstall, or a repo preview). */
export interface SkillsOperation {
  id: string
  op: SkillsOperationKind
  scope: 'global' | 'project'
  status: 'running' | 'succeeded' | 'failed' | 'cancelled'
  /** CLI progress lines, newest last (capped). */
  output: string[]
  error: string | null
  /** Preview only: the skills the repository offers. */
  result: { skills?: { name: string, description: string }[] } | null
  startedAt: string
  finishedAt: string | null
}

// ── Decision events ─────────────────────────────────────

export type DecisionEventStatus = 'open' | 'decided' | 'applied' | 'withdrawn' | 'closed'

export interface DecisionEventOption {
  id: string
  label: string
  impact: string
}

export interface DecisionEventRecommendation {
  optionId: string
  reason: string
}

export interface DecisionEventNotify {
  type: 'bkd-follow-up'
  bkdUrl?: string
  projectId: string
  issueId: string
}

export interface DecisionEventDecision {
  optionId: string | null
  instruction: string
  decidedBy: string
  decidedAt: string
}

export type DecisionEventIssueLink = MessageIssueLink

export interface DecisionEvent {
  id: string
  status: DecisionEventStatus
  campaignId: string
  ref: string | null
  question: string
  context: string
  options: DecisionEventOption[]
  recommendation: DecisionEventRecommendation | null
  blocks: string | null
  continues: string | null
  notify: DecisionEventNotify
  decision: DecisionEventDecision | null
  outcome: string | null
  withdrawReason: string | null
  closeReason: string | null
  notifiedAt: string | null
  links: {
    projectName: string | null
    ref: DecisionEventIssueLink | null
    notify: DecisionEventIssueLink | null
  }
  createdAt: string
  updatedAt: string
}

// ── Messages ────────────────────────────────────────────

export type MessageKind = 'decision' | 'notification'

/** `reply`: answering wakes the source issue with a follow-up. */
export type MessageExpects = 'none' | 'reply'

export type MessageLevel = 'info' | 'success' | 'warning' | 'error'

export type MessageStatus
  = | 'unread'
    | 'read'
    | 'open'
    | 'decided'
    | 'replied'
    | 'applied'
    | 'withdrawn'
    | 'closed'

export interface MessageSource {
  projectId: string
  issueId: string
}

export interface MessageReply {
  text: string
  repliedBy: string
  repliedAt: string
}

export interface MessageIssueLink {
  issueId: string
  projectId: string
  issueNumber: number
  title: string
}

export interface Message {
  id: string
  kind: MessageKind
  expects: MessageExpects
  status: MessageStatus
  level: MessageLevel
  campaignId: string | null
  source: MessageSource | null
  ref: string | null
  title: string
  body: string
  options: DecisionEventOption[]
  recommendation: DecisionEventRecommendation | null
  blocks: string | null
  continues: string | null
  decision: DecisionEventDecision | null
  reply: MessageReply | null
  outcome: string | null
  withdrawReason: string | null
  closeReason: string | null
  notifiedAt: string | null
  links: {
    projectName: string | null
    ref: MessageIssueLink | null
    source: MessageIssueLink | null
  }
  createdAt: string
  updatedAt: string
}

// ── Upgrade (lode supervisor) ───────────────────────────

export type LodeStatus =
  | 'starting'
  | 'running'
  | 'held'
  | 'updating'
  | 'rolling-back'
  | 'stopping'
  | 'stopped'
  | 'error'

export interface UpgradeHistoryEntry {
  version: string
  at: string
  result: 'good' | 'bad'
}

export interface UpgradeStatus {
  /** False when BKD runs outside lode (dev, or a bare `bun src/index.ts`). */
  supervised: boolean
  status: LodeStatus | null
  current: string | null
  lastGood: string | null
  available: string | null
  hasUpdate: boolean
  /** The version lode was asked to install, until it consumes the request. */
  target: string | null
  lastCheck: string | null
  lastError: string | null
  /** A requested check lode has not answered yet. */
  checking: boolean
  /** Why the last requested check failed. */
  checkError: string | null
  history: UpgradeHistoryEntry[]
}

export interface VersionInfo {
  version: string
  commit: string
  supervised: boolean
  activeVersion: string | null
  /** The supervising lode's build, when lode reports it (>= 0.3.0). */
  lode: { version: string, commit: string | null } | null
}
