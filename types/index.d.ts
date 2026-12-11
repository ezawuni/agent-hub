export type RouteTier = 'haiku' | 'sonnet' | 'main'

export type RouteDecision = {
  at: number
  tier: RouteTier
  model: string
  prompt: string
  why: string
}

export type ToolEvent = {
  id: string
  tool: string
  agentId?: string
  summary: string
  isDone: boolean
  isError: boolean
  at: number
}

export type ModelTokens = {
  model: string
  input: number
  output: number
  cached: number
  steps: number
}

export type InboxMessage = {
  at: number
  direction: 'in' | 'out'
  peer: string
  text: string
}

export type PolishResult = { original: string; improved: string } | null

export type StudioState = { draft: string; improved: string; error?: string } | null

export type HubTab = 'overview' | 'agents' | 'activity' | 'router'

declare module 'claude-code' {
  interface PluginState {
    'agent-hub': {
      routes: Shaped<RouteDecision[]>
      isRouterOn: boolean
      forceNext: RouteTier | null
      tools: Shaped<ToolEvent[]>
      tokens: Shaped<ModelTokens[]>
      inbox: Shaped<InboxMessage[]>
      tick: number
      polish: PolishResult
      isPolishing: boolean
      isAutoImprove: boolean
      studio: StudioState
      tab: HubTab
    }
  }
}
