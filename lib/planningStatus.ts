import type { PlanningStatus } from '../types'

// Projects and snapshots created before plan states were introduced are stable.
export function normalizePlanningStatus(value: unknown): PlanningStatus {
  return value === 'draft' ? 'draft' : 'stable'
}

export function isPlanningStatus(value: unknown): value is PlanningStatus {
  return value === 'draft' || value === 'stable'
}
