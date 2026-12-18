import { normalizeWorkspaceFilters, workspaceFilterCount, type WorkspaceFilters } from './workspaceFilters'
import { normalizeTaskDateFilter, type TaskDateFilter } from './taskDateFilter'

export type TaskFilterConditions = {
  query: string
  filters: WorkspaceFilters
  dateFilter: TaskDateFilter | null
}
export type SavedTaskFilter = TaskFilterConditions & { name: string }
export type TaskFilterPreferences = { revision: number; presets: SavedTaskFilter[] }
export const MAX_TASK_PRESETS = 20
export const MAX_FILTER_NAME = 48
export const emptyFilterPreferences = (): TaskFilterPreferences => ({ revision: 0, presets: [] })

// Only store conditions. In particular, a relative date stays relative, and
// neither project records nor the current user's layout belong in a preset.
export function normalizeFilterPreferences(input: unknown): TaskFilterPreferences | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const { revision, presets } = input as Partial<TaskFilterPreferences>
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 || revision > 2147483646
    || !Array.isArray(presets) || presets.length > MAX_TASK_PRESETS) return null
  const seen = new Set<string>()
  const normalized: SavedTaskFilter[] = []
  for (const item of presets) {
    if (!item || typeof item !== 'object' || typeof item.name !== 'string' || typeof item.query !== 'string') return null
    const name = item.name.trim()
    const query = item.query.trim()
    if (!name || name.length > MAX_FILTER_NAME || query.length > 200 || seen.has(name.toLowerCase())
        || /[\u0000-\u001f]/.test(name) || query.includes('\0')) return null
    const filters = normalizeWorkspaceFilters(item.filters)
    const dateFilter = normalizeTaskDateFilter(item.dateFilter)
    if (!filters || dateFilter === undefined || (!query && !dateFilter && !workspaceFilterCount(filters))) return null
    seen.add(name.toLowerCase())
    normalized.push({ name, query, filters, dateFilter })
  }
  return { revision, presets: normalized }
}
