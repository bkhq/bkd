interface TurnParams {
  threadId?: string
  thread?: { id?: string, parentThreadId?: string | null }
  turn?: { id?: string, status?: string }
  turnId?: string
}

/**
 * Track one app-server thread in wire order. The protocol reader and log
 * parser can run at different speeds, so each follows its own input stream.
 */
export class CodexTurnTracker {
  threadId?: string
  turnId?: string
  private lastCompletedId?: string

  response(result: TurnParams | undefined): void {
    this.threadId ??= result?.thread?.id
    const id = result?.turn?.id ?? result?.turnId
    if (id && id !== this.lastCompletedId) this.turnId = id
  }

  accept(method: string, params: TurnParams = {}): boolean {
    const threadId = params.threadId ?? params.thread?.id
    if (this.threadId && threadId && threadId !== this.threadId) return false
    if (method === 'thread/started') {
      if (!this.threadId && params.thread?.parentThreadId) return false
      this.threadId ??= threadId
    }

    const id = params.turn?.id ?? params.turnId
    if (method === 'turn/started') {
      if (id && id === this.lastCompletedId) return false
      this.threadId ??= threadId
      if (id) this.turnId = id
    }
    if (method === 'turn/completed') {
      const status = params.turn?.status
      // Legacy app-servers may omit status or IDs.
      if (status !== undefined && !['completed', 'interrupted', 'failed'].includes(status)) return false
      if (threadId && this.turnId && !id) return false
      if (id && (id === this.lastCompletedId || (this.turnId && id !== this.turnId))) return false
      this.lastCompletedId = id ?? this.turnId
      this.turnId = undefined
    }
    return true
  }
}
