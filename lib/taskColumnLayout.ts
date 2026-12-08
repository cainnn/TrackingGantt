// Only the former shipped default is migrated; explicit custom layouts remain intact.
const LEGACY_DEFAULT = ['assignee', 'status', 'pct', 'start', 'duration', 'pred', 'succ', 'lag', 'taskType', 'ctype', 'cdate', 'ddate']
export function isLegacyDefaultColumns(columns: readonly string[]): boolean {
  const previous = LEGACY_DEFAULT.filter(key => key !== 'taskType')
  return [LEGACY_DEFAULT, previous].some(keys => keys.length === columns.length && keys.every((key, index) => columns[index] === key))
}

export function allocationColumns(columns: readonly string[]): string[] {
  return [...new Set(columns.map(key => key === 'assignee' ? 'assigned' : key))]
}
