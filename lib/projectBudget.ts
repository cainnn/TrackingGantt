import type { Task } from '../types'
import type { ProjectSettings } from './projectSettings'
import type { TaskMeta } from './projectWorkspace'
import { resourceCost, type VirtualAllocation, type VirtualResource } from './teamWorkspace'
import { capacityInSpan } from './effort'

/** Keep editable amounts as integer fen, including legitimate zero amounts. */
export const MAX_BUDGET_CENTS = 999_999_999_999
export function parseBudgetCents(value: string): number | null {
  const text = value.trim().normalize('NFKC')
  if (!text) return null
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(text)) throw new Error('请输入非负金额，整数最多 10 位，小数最多 2 位')
  const [whole, fraction = ''] = text.split('.')
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
}

export function resourceQuantity(resource: VirtualResource, quantity: number, task?: Task, settings?: ProjectSettings | null) {
  return resource.kind === 'labor' && settings?.workloadMode === 'duration' && task
    ? capacityInSpan(task, settings, { name: resource.name, hoursPerDay: resource.capacity, workdays: resource.workdays }) : quantity
}

/** All automatic budget views round each resource assignment to cents. */
export function resourceBudget(resource: VirtualResource, amount: number, task?: Task, settings?: ProjectSettings | null) {
  const quantity = resourceQuantity(resource, amount, task, settings)
  return { quantity, cents: Math.round(100 * resourceCost(resource.kind, resource.rate, quantity)) }
}

export function convertedLaborCents(meta?:TaskMeta) {
  return meta?.people?.reduce((sum,person)=>sum+(person.convertedCostCents??0),0)??0
}

/** Automatic costs are computed, never copied over the user's manual amounts. */
export function projectBudget(tasks: Task[], meta: Record<string, TaskMeta>, settings: ProjectSettings | null | undefined,
  allocations: VirtualAllocation[]) {
  const byId = new Map(tasks.filter(t => !t.is_deleted).map(t => [t.id, t]))
  const costs: Record<string, number> = {}, labor: Record<string, number> = {}
  const manual = settings?.autoBudget === false
  if (manual) for (const id of byId.keys()) costs[id] = meta[id]?.budgetCents ?? 0
  // A conversion replaces the labor assignment, so count its carried cost once.
  if (!manual) for (const id of byId.keys()) {
    const carried=convertedLaborCents(meta[id])
    if (carried) costs[id]=carried
  }
  for (const a of allocations) {
    if (!a.task_id || !byId.has(a.task_id)) continue
    const { quantity, cents } = resourceBudget(a, a.quantity, byId.get(a.task_id), settings)
    if (!manual) costs[a.task_id] = (costs[a.task_id] ?? 0) + cents
    if (a.kind === 'labor') labor[a.task_id] = (labor[a.task_id] ?? 0) + quantity
  }
  return { costs, labor }
}
