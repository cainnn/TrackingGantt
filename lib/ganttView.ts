export const NAME_PLACEMENTS = ['right', 'inside', 'hidden'] as const
export const GRID_SKINS = ['horizontal', 'none', 'vertical', 'grid'] as const
export const VIEW_MODES = ['auto', 'compact', 'touch'] as const
export const CHART_ZOOM = { min: 50, max: 200, step: 10, normal: 100 } as const

export interface GanttViewOptions {
  taskName: typeof NAME_PLACEMENTS[number]
  strikeCompleted: boolean
  fadeCompleted: boolean
  avatars: boolean
  today: boolean
  daysOff: boolean
  advanced: boolean
  weekdays: boolean
  skin: typeof GRID_SKINS[number]
  mode: typeof VIEW_MODES[number]
  /** Percent for the complete grid and timeline. Older layouts imply 100%. */
  chartZoom?: number
}

export const DEFAULT_GANTT_VIEW: GanttViewOptions = {
  taskName: 'right', strikeCompleted: false, fadeCompleted: false,
  avatars: false, today: true, daysOff: true, advanced: true, weekdays: true,
  skin: 'grid', mode: 'auto',
}

/** Project only known presentation fields. Layout JSON is shared with the preferences API. */
export function normalizeGanttView(value: unknown): GanttViewOptions | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { taskName, strikeCompleted, fadeCompleted, avatars, today, daysOff, advanced, weekdays, skin, mode, chartZoom } = value as Partial<GanttViewOptions>
  if (!taskName || !NAME_PLACEMENTS.includes(taskName) || !skin || !GRID_SKINS.includes(skin)
    || !mode || !VIEW_MODES.includes(mode) || typeof strikeCompleted !== 'boolean' || typeof fadeCompleted !== 'boolean'
    || typeof avatars !== 'boolean' || typeof today !== 'boolean' || typeof daysOff !== 'boolean'
    || typeof advanced !== 'boolean' || typeof weekdays !== 'boolean') return null
  if (chartZoom !== undefined && (!Number.isInteger(chartZoom) || chartZoom < CHART_ZOOM.min
    || chartZoom > CHART_ZOOM.max || chartZoom % CHART_ZOOM.step !== 0)) return null
  return { taskName, strikeCompleted, fadeCompleted, avatars, today, daysOff, advanced, weekdays, skin, mode,
    ...(chartZoom !== undefined ? { chartZoom } : {}) }
}

/** A local change is newer than the saved layout only until a new revision arrives. */
export function readQuickView(raw: string | null, revision: number): GanttViewOptions | null {
  try {
    const saved = JSON.parse(raw ?? 'null')
    return saved?.revision === revision ? normalizeGanttView(saved.appearance) : null
  } catch { return null }
}

export function ganttRowSize(mode: GanttViewOptions['mode'], coarse: boolean) {
  if (mode === 'compact') return { row: 26, bar: 18 }
  if (mode === 'touch' || coarse) return { row: 44, bar: 28 }
  return { row: 32, bar: 22 }
}
