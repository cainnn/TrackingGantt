export function allocationColumns(columns: readonly string[]): string[] {
  return [...new Set(columns.map(key => key === 'assignee' ? 'assigned' : key))]
}

// A quick column selection belongs to the active server layout revision.
export function readQuickColumns(raw: string | null, revision: number): string[] | null {
  try {
    const pref = JSON.parse(raw ?? 'null')
    if (pref?.revision === revision && Array.isArray(pref.columns) &&
        pref.columns.every((key: unknown) => typeof key === 'string')) return pref.columns
  } catch { /* ignore invalid browser preferences */ }
  return null
}
