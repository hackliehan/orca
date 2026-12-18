import type { TuiAgent } from '../catalog/tui-agent'
import type { ProviderRateLimits } from '../../agent-usage/rate-limits/rate-limit-types'
import type { AgentProfileBinding } from './named-agent-profile'

export type AgentProfileAccountIdentity = {
  status: 'ok' | 'signed-out' | 'unavailable' | 'error'
  email?: string | null
  displayName?: string | null
  workspaceLabel?: string | null
  plan?: string | null
  accountHome?: string | null
  error?: string | null
}

export type AgentProfileAccountSnapshot = {
  profileId: string
  name: string
  baseAgent: TuiAgent
  enabled: boolean
  command: string
  binding: AgentProfileBinding
  account: AgentProfileAccountIdentity
  rateLimits: ProviderRateLimits | null
  probedAt: number | null
  isFetching: boolean
}
