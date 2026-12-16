'use client'

import { saveAs } from 'file-saver'
import type { Task, Dependency, ProjectLine } from '@/types'
import { parseLocal } from '../clientTime'

// ── A4 landscape in pt ──────────────────────────────────────────────────
const A4W = 841.89
const A4H = 595.28
const MARGIN = 28
const CONTENT_W = A4W - MARGIN * 2

// ── Fixed layout ────────────────────────────────────────────────────────
const TITLE_H = 38
const HDR_H   = 24
const ROW_H   = 28
const BAR_H   = 14
const BAR_TOP = (ROW_H - BAR_H) / 2
const F_BAR   = 8
const F_LABEL = 8
const F_HDR   = 10
const F_TITLE = 13

// ── Helpers ─────────────────────────────────────────────────────────────
function sod(d: Date): Date { const r = new Date(d); r.setHours(0,0,0,0); return r }
function addDays(d: Date, n: number): Date { const r = new Date(d); r.setDate(r.getDate()+n); return r }
function diffDays(a: Date, b: Date): number { return Math.round((sod(b).getTime()-sod(a).getTime())/86400000) }
function diffDaysExact(a: Date, b: Date): number {
  return diffDays(a, b) + (b.getHours() * 60 + b.getMinutes() - a.getHours() * 60 - a.getMinutes()) / 1440
}
// A date without a time is a project-local calendar day, even west of UTC.
function chartDate(value: string): Date {
  const date = parseLocal(value)
  if (!date) throw new Error('图表包含无效日期，请检查任务日期和标记线。')
  return date
}
function escXml(s: string): string { return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;') }
function fmtYmdHm(s: string): string {
  const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/)
  return m ? (m[2] ? `${m[1]} ${m[2]}` : m[1]) : s
}

interface FlatRow { task: Task; level: number }

function flattenForExport(tasks: Task[]): FlatRow[] {
  const kids: Record<string, Task[]> = {}
  tasks.forEach(t => {
    const k = t.parent_id ?? '__root__'
    if (!kids[k]) kids[k] = []
    kids[k].push(t)
  })
  Object.values(kids).forEach(arr => arr.sort((a,b) => a.order_index - b.order_index))
  const result: FlatRow[] = []
  function walk(pid: string | null, level: number) {
    ;(kids[pid ?? '__root__'] ?? []).forEach(t => {
      result.push({ task: t, level })
      walk(t.id, level + 1)
    })
  }
  walk(null, 1)
  return result
}

function computeTimeline(tasks: Task[]) {
  const dates = tasks.flatMap(t => {
    const r: Date[] = []
    if (t.start_date) r.push(sod(chartDate(t.start_date)))
    if (t.end_date) r.push(sod(chartDate(t.end_date)))
    return r
  })
  if (dates.length === 0) {
    const o = sod(new Date())
    return { origin: o, totalDays: 60 }
  }
  const mn = new Date(Math.min(...dates.map(d => d.getTime())))
  const mx = new Date(Math.max(...dates.map(d => d.getTime())))
  const origin = new Date(mn.getFullYear(), mn.getMonth(), 1)
  const mxEnd = new Date(mx.getFullYear(), mx.getMonth() + 1, 1)
  return { origin, totalDays: diffDays(origin, mxEnd) }
}

// ── Ellipsis row marker ─────────────────────────────────────────────────
interface EllipsisRow { isEllipsis: true; count: number }
type ExportRow = (FlatRow & { isEllipsis?: false }) | EllipsisRow

// ── Shared chart data ───────────────────────────────────────────────────
interface ChartData {
  rows: ExportRow[]
  activeTasks: Task[]
  dependencies: Dependency[]
  origin: Date
  totalDays: number
  colW: number
  months: { label: string; startD: number; endD: number }[]
  projectName: string
  statusDate?: string | null
  projectLines?: ProjectLine[]
  summarySet: Set<string>
  projectStart: string | null
  projectEnd: string | null
}

function fmtDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
}

// ── Filter key tasks for single-page export ─────────────────────────────
// Returns: earliest tasks + tasks crossing status date + latest tasks,
// with ellipsis markers for omitted sections, all fitting on one page.
function selectKeyTasks(flatRows: FlatRow[], statusDate: string | null, maxRows: number): ExportRow[] {
  // Separate leaf tasks (with dates) for selection; keep summaries aside
  const leafRows = flatRows.filter(r => r.task.start_date && r.task.end_date)
  if (leafRows.length <= maxRows) return flatRows // all fit — no filtering needed

  const sd = statusDate ? chartDate(statusDate) : null

  // Categorize tasks
  const crossing: FlatRow[] = []   // tasks that span across status date
  if (sd) {
    for (const r of leafRows) {
      const s = chartDate(r.task.start_date!)
      const e = chartDate(r.task.end_date!)
      if (s < sd && e > sd) crossing.push(r)
    }
  }

  // Sort by start_date for earliest/latest picks
  const byStart = [...leafRows].sort((a, b) =>
    chartDate(a.task.start_date!).getTime() - chartDate(b.task.start_date!).getTime())
  const byEnd = [...leafRows].sort((a, b) =>
    chartDate(b.task.end_date!).getTime() - chartDate(a.task.end_date!).getTime())

  // Budget rows: reserve slots for ellipsis separators (up to 2)
  const budgetForTasks = maxRows - 2 // 2 ellipsis rows
  const crossingBudget = Math.min(crossing.length, Math.ceil(budgetForTasks * 0.5))
  const remaining = budgetForTasks - crossingBudget
  const edgeBudget = Math.max(Math.floor(remaining / 2), 2)

  // Collect unique task IDs
  const selected = new Set<string>()
  const pickEarliest: FlatRow[] = []
  for (const r of byStart) {
    if (pickEarliest.length >= edgeBudget) break
    if (!selected.has(r.task.id)) { selected.add(r.task.id); pickEarliest.push(r) }
  }
  const pickCrossing: FlatRow[] = []
  for (const r of crossing) {
    if (pickCrossing.length >= crossingBudget) break
    if (!selected.has(r.task.id)) { selected.add(r.task.id); pickCrossing.push(r) }
  }
  const pickLatest: FlatRow[] = []
  for (const r of byEnd) {
    if (pickLatest.length >= edgeBudget) break
    if (!selected.has(r.task.id)) { selected.add(r.task.id); pickLatest.push(r) }
  }

  // Also include parent tasks for selected tasks
  const taskMap = new Map(flatRows.map(r => [r.task.id, r]))
  const parentRows: FlatRow[] = []
  for (const id of selected) {
    const r = taskMap.get(id)
    if (r?.task.parent_id && !selected.has(r.task.parent_id)) {
      const pr = taskMap.get(r.task.parent_id)
      if (pr) { selected.add(r.task.parent_id); parentRows.push(pr) }
    }
  }

  // Sort each group by original flat order index
  const orderMap = new Map(flatRows.map((r, i) => [r.task.id, i]))
  const sortByOrder = (arr: FlatRow[]) => arr.sort((a, b) => (orderMap.get(a.task.id) ?? 0) - (orderMap.get(b.task.id) ?? 0))

  sortByOrder(pickEarliest)
  sortByOrder(pickCrossing)
  sortByOrder(pickLatest)
  sortByOrder(parentRows)

  // Build final rows with ellipsis separators
  // Merge all selected into one ordered list, insert ellipsis where there are gaps
  const allSelected = [...new Set([...parentRows, ...pickEarliest, ...pickCrossing, ...pickLatest])]
  allSelected.sort((a, b) => (orderMap.get(a.task.id) ?? 0) - (orderMap.get(b.task.id) ?? 0))

  // Deduplicate
  const seen = new Set<string>()
  const deduped: FlatRow[] = []
  for (const r of allSelected) {
    if (!seen.has(r.task.id)) { seen.add(r.task.id); deduped.push(r) }
  }

  // Insert ellipsis markers where consecutive original indices have gaps
  const result: ExportRow[] = []
  for (let i = 0; i < deduped.length; i++) {
    const curIdx = orderMap.get(deduped[i].task.id) ?? 0
    if (i > 0) {
      const prevIdx = orderMap.get(deduped[i - 1].task.id) ?? 0
      if (curIdx - prevIdx > 1) {
        result.push({ isEllipsis: true, count: curIdx - prevIdx - 1 })
      }
    }
    result.push({ ...deduped[i], isEllipsis: false })
  }

  // Check if there are omitted tasks after the last selected task
  const lastIdx = orderMap.get(deduped[deduped.length - 1].task.id) ?? 0
  if (lastIdx < flatRows.length - 1) {
    result.push({ isEllipsis: true, count: flatRows.length - 1 - lastIdx })
  }

  return result
}

function prepareChartData(
  tasks: Task[], dependencies: Dependency[], projectName: string,
  statusDate?: string | null, projectLines?: ProjectLine[],
  fullExport = false,
  projectStartDate?: string | null, projectEndDate?: string | null,
  summaryIds?: ReadonlySet<string>,
): ChartData {
  const activeTasks = tasks.filter(t => !t.is_deleted)
  const allRows = flattenForExport(activeTasks)
  const { origin, totalDays } = computeTimeline(activeTasks)
  const colW = CONTENT_W / totalDays

  let rows: ExportRow[]
  if (fullExport) {
    rows = allRows.map(r => ({ ...r, isEllipsis: false as const }))
  } else {
    // Calculate max rows that fit on one A4 page
    const pageBodyH = A4H - MARGIN * 2 - TITLE_H - HDR_H
    const maxRows = Math.max(Math.floor(pageBodyH / ROW_H), 6)
    rows = selectKeyTasks(allRows, statusDate ?? null, maxRows)
  }

  const months: { label: string; startD: number; endD: number }[] = []
  let mStart = 0, mLabel = ''
  for (let d = 0; d <= totalDays; d++) {
    const date = addDays(origin, d)
    const label = `${date.getFullYear()}年${date.getMonth()+1}月`
    if (d === 0) { mStart = 0; mLabel = label }
    else if (label !== mLabel || d === totalDays) {
      months.push({ label: mLabel, startD: mStart, endD: d })
      mStart = d; mLabel = label
    }
  }

  const summarySet = new Set(summaryIds)
  activeTasks.forEach(t => { if (t.parent_id) summarySet.add(t.parent_id) })

  const starts = activeTasks.map(t => t.start_date).filter(Boolean) as string[]
  const ends = activeTasks.map(t => t.end_date).filter(Boolean) as string[]
  const taskStart = starts.length ? fmtDate(chartDate(starts.reduce((a,b) => a < b ? a : b))) : null
  const taskEnd = ends.length ? fmtDate(chartDate(ends.reduce((a,b) => a > b ? a : b))) : null
  const projectStartDefined = projectStartDate ? projectStartDate.split('T')[0] : null
  const projectEndDefined = projectEndDate ? projectEndDate.split('T')[0] : null
  const projectStart = projectStartDefined ?? taskStart
  const projectEnd = projectEndDefined ?? taskEnd

  return { rows, activeTasks, dependencies, origin, totalDays, colW, months, projectName, statusDate, projectLines, summarySet, projectStart, projectEnd }
}

// ── Render header (title + month bar) ───────────────────────────────────
function renderHeader(cd: ChartData): string {
  const parts: string[] = []
  parts.push(`<text x="${CONTENT_W/2}" y="13" text-anchor="middle" font-size="${F_TITLE}" font-weight="bold" fill="#111827">${escXml(cd.projectName)}</text>`)
  if (cd.projectStart || cd.projectEnd || cd.statusDate) {
    const dateLine = [`开工 ${cd.projectStart ?? '—'}`, `完工 ${cd.projectEnd ?? '—'}`]
    if (cd.statusDate) dateLine.push('状态日期 ' + fmtYmdHm(cd.statusDate))
    parts.push(`<text x="${CONTENT_W/2}" y="29" text-anchor="middle" font-size="9" fill="#556371">${escXml(dateLine.join('　·　'))}</text>`)
  }
  const hy = TITLE_H
  parts.push(`<rect x="0" y="${hy}" width="${CONTENT_W}" height="${HDR_H}" fill="#f9fafb"/>`)
  parts.push(`<line x1="0" y1="${hy + HDR_H}" x2="${CONTENT_W}" y2="${hy + HDR_H}" stroke="#d1d5db"/>`)
  for (const m of cd.months) {
    const x = m.startD * cd.colW
    const w = (m.endD - m.startD) * cd.colW
    parts.push(`<line x1="${x}" y1="${hy}" x2="${x}" y2="${hy + HDR_H}" stroke="#d1d5db"/>`)
    if (w > 30) {
      parts.push(`<text x="${x + w/2}" y="${hy + HDR_H - 7}" text-anchor="middle" font-size="${F_HDR}" font-weight="600" fill="#374151">${m.label}</text>`)
    }
  }
  parts.push(`<line x1="${CONTENT_W}" y1="${hy}" x2="${CONTENT_W}" y2="${hy + HDR_H}" stroke="#d1d5db"/>`)
  return parts.join('\n')
}

// ── Render rows [fromIdx, toIdx) at vertical offset bodyY ───────────────
function renderRows(cd: ChartData, fromIdx: number, toIdx: number, bodyY: number): string {
  const dateToX = (d: Date) => diffDaysExact(cd.origin, d) * cd.colW
  const parts: string[] = [], labels: string[] = []
  // Draw labels above date lines and dependencies. Measure the actual font so
  // CJK names are not placed inside bars sized for half-width Latin text.
  const context = document.createElement('canvas').getContext('2d')
  const label = (name: string, right: number, left: number, y: number, color: string, weight = 500) => {
    if (context) context.font = `${weight} ${F_LABEL}px system-ui,-apple-system,sans-serif`
    const measure = (text: string) => context?.measureText(text).width ?? text.length * F_LABEL
    const width = measure(name)
    const before = right + width > CONTENT_W && left > CONTENT_W - right
    const space = before ? left : CONTENT_W - right
    // Very long bars may leave no room on either side. The white outline
    // maintains contrast when a name has to sit over a bar.
    const x = space < width ? Math.max(0, Math.min(left + 6, CONTENT_W - width)) : before ? left - width : right
    let text = name
    if (width > CONTENT_W) {
      const chars = Array.from(name)
      let low = 0, high = chars.length
      while (low + 1 < high) {
        const mid = Math.floor((low + high) / 2)
        if (measure(chars.slice(0, mid).join('') + '…') > CONTENT_W) high = mid
        else low = mid
      }
      text = chars.slice(0, low).join('') + '…'
    }
    labels.push(`<text x="${x}" y="${y}" font-size="${F_LABEL}" font-weight="${weight}" fill="${color}" stroke="white" stroke-width="1.8" stroke-linejoin="round" paint-order="stroke">${escXml(text)}</text>`)
  }

  for (let i = fromIdx; i < toIdx; i++) {
    const row = cd.rows[i]
    const ri = i - fromIdx
    const ry = bodyY + ri * ROW_H

    // Ellipsis separator row
    if (row.isEllipsis) {
      parts.push(`<rect x="0" y="${ry}" width="${CONTENT_W}" height="${ROW_H}" fill="#f9fafb"/>`)
      parts.push(`<line x1="0" y1="${ry + ROW_H}" x2="${CONTENT_W}" y2="${ry + ROW_H}" stroke="#e5e7eb"/>`)
      const cy = ry + ROW_H / 2
      // Draw three dots and omitted count
      for (let di = -1; di <= 1; di++) {
        parts.push(`<circle cx="${CONTENT_W / 2 + di * 10}" cy="${cy}" r="2" fill="#9ca3af"/>`)
      }
      parts.push(`<text x="${CONTENT_W / 2 + 22}" y="${cy + F_BAR * 0.35}" font-size="${F_BAR}" fill="#9ca3af">省略 ${row.count} 个任务</text>`)
      continue
    }

    const t = row.task
    const isSumm = cd.summarySet.has(t.id)
    const pct = Math.min(100, Math.max(0, t.percent_done ?? 0))

    if (ri % 2 === 1) parts.push(`<rect x="0" y="${ry}" width="${CONTENT_W}" height="${ROW_H}" fill="#fafafa"/>`)
    for (const m of cd.months) {
      parts.push(`<line x1="${m.startD * cd.colW}" y1="${ry}" x2="${m.startD * cd.colW}" y2="${ry + ROW_H}" stroke="#f0f0f0"/>`)
    }
    parts.push(`<line x1="0" y1="${ry + ROW_H}" x2="${CONTENT_W}" y2="${ry + ROW_H}" stroke="#e5e7eb"/>`)

    if (t.start_date && t.end_date) {
      const bx = dateToX(chartDate(t.start_date))
      const bw = Math.max(dateToX(chartDate(t.end_date)) - bx, 3)
      const by = ry + BAR_TOP

      if (t.is_milestone) {
        const mx = bx, my = by + BAR_H / 2, r = 5
        parts.push(`<polygon points="${mx},${my-r} ${mx+r},${my} ${mx},${my+r} ${mx-r},${my}" fill="#f59e0b" stroke="#d97706" stroke-width="0.8"/>`)
        label(t.name, mx + r + 4, mx - r - 4, my + F_LABEL * 0.35, '#92400e')
      } else if (isSumm) {
        const sh = 5, sy = by + (BAR_H - sh) / 2
        parts.push(`<rect x="${bx}" y="${sy}" width="${bw}" height="${sh}" rx="1" fill="#98debc"/>`)
        if (pct > 0) parts.push(`<rect x="${bx}" y="${sy}" width="${bw * pct / 100}" height="${sh}" rx="1" fill="#338362"/>`)
        label(t.name + ' · ' + pct + '%', bx, bx + bw, sy - 2, '#17644b', 600)
      } else {
        parts.push(`<rect x="${bx}" y="${by}" width="${bw}" height="${BAR_H}" rx="2" fill="#a5e3df" stroke="#5cbfb8" stroke-width="0.5"/>`)
        if (pct > 0) {
          parts.push(`<rect x="${bx}" y="${by}" width="${bw * pct / 100}" height="${BAR_H}" rx="2" fill="#087f87"/>`)
        }
        label(t.name, bx + bw + 4, bx - 4, by + BAR_H / 2 + F_LABEL * 0.35, '#263b4c')
      }
    } else {
      label(t.name + '（未排期）', 4, 0, ry + ROW_H / 2 + F_LABEL * 0.35, '#536673')
    }
  }
  const bottom = bodyY + (toIdx - fromIdx) * ROW_H
  parts.push(renderVerticalLines(cd, bodyY, bottom), renderDeps(cd, fromIdx, toIdx, bodyY))
  return parts.join('\n') + labels.join('\n')
}

// ── Render dependency arrows (only for visible row range) ───────────────
function renderDeps(cd: ChartData, fromIdx: number, toIdx: number, bodyY: number): string {
  const dateToX = (d: Date) => diffDaysExact(cd.origin, d) * cd.colW
  // Build row index mapping only for non-ellipsis rows
  const rowIndex: Record<string, number> = {}
  cd.rows.forEach((r, i) => { if (!r.isEllipsis) rowIndex[r.task.id] = i })
  const taskMap: Record<string, Task> = {}
  cd.activeTasks.forEach(t => { taskMap[t.id] = t })

  const parts: string[] = []
  parts.push(`<defs><marker id="exp-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="4" markerHeight="4" orient="auto"><path d="M0,0 L8,4 L0,8 Z" fill="#9ca3af"/></marker></defs>`)

  for (const dep of cd.dependencies) {
    const fi = rowIndex[dep.from_task_id]; const ti = rowIndex[dep.to_task_id]
    if (dep.active === false || fi === undefined || ti === undefined) continue
    if (fi >= toIdx && ti >= toIdx) continue
    if (fi < fromIdx && ti < fromIdx) continue
    const ft = taskMap[dep.from_task_id]; const tt = taskMap[dep.to_task_id]
    const from = dep.type < 2 ? ft?.start_date : ft?.end_date
    const to = dep.type % 2 === 0 ? tt?.start_date : tt?.end_date
    if (!from || !to) continue
    const fx = dateToX(chartDate(from)), tx = dateToX(chartDate(to))
    const y = (i: number) => bodyY + Math.min(toIdx - fromIdx, Math.max(0, i - fromIdx + 0.5)) * ROW_H
    const fy = y(fi), ty = y(ti)
    const mx = fx + (dep.type < 2 ? -6 : 6)
    parts.push(`<path d="M${fx},${fy} H${mx} V${ty} H${tx}" fill="none" stroke="#879aa9" stroke-width="0.8" marker-end="url(#exp-arrow)"/>`)
  }
  return parts.join('\n')
}

// ── Render vertical lines (project start/end, status date, project lines) ──
function renderVerticalLines(cd: ChartData, topY: number, bottomY: number): string {
  const dateToX = (d: Date) => diffDaysExact(cd.origin, d) * cd.colW
  const parts: string[] = []
  const marker = (value: string | null | undefined, color: string, label?: string) => {
    if (!value) return
    const px = dateToX(chartDate(value))
    if (px < 0 || px > CONTENT_W) return
    parts.push(`<line x1="${px}" y1="${topY}" x2="${px}" y2="${bottomY}" stroke="${escXml(color)}" stroke-width="0.8" stroke-dasharray="4,3"/>`)
    if (label) {
      const before = px > CONTENT_W / 2
      parts.push(`<text x="${px + (before ? -2 : 2)}" y="${topY - 3}" text-anchor="${before ? 'end' : 'start'}" font-size="7" fill="${escXml(color)}">${escXml(label)}</text>`)
    }
  }
  marker(cd.projectStart, '#8aa2b9')
  marker(cd.projectEnd, '#8aa2b9')
  marker(cd.statusDate, '#dc3648')
  for (const line of cd.projectLines ?? []) if (line.visible) marker(line.line_date, line.color, line.name)
  return parts.join('\n')
}

// ── Build single-page SVG (key tasks already filtered to fit one A4 page) ──
function buildSinglePageSvg(cd: ChartData, height = A4H): { svg: string; width: number; height: number } {
  const bodyY  = TITLE_H + HDR_H

  const parts: string[] = []
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${A4W}" height="${height}" viewBox="0 0 ${A4W} ${height}" style="font-family:system-ui,-apple-system,sans-serif">`)
  parts.push(`<rect width="${A4W}" height="${height}" fill="white"/>`)
  parts.push(`<g transform="translate(${MARGIN},${MARGIN})">`)
  parts.push(renderHeader(cd))
  parts.push(renderRows(cd, 0, cd.rows.length, bodyY))
  parts.push('</g></svg>')
  return { svg: parts.join('\n'), width: A4W, height }
}

// ── Render SVG to canvas ────────────────────────────────────────────────
async function svgToCanvas(svgStr: string, svgW: number, svgH: number, dpi: number, markTrial=false): Promise<HTMLCanvasElement> {
  const cw = Math.round(svgW * dpi)
  const ch = Math.round(svgH * dpi)
  const canvas = document.createElement('canvas')
  canvas.width = cw; canvas.height = ch
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, cw, ch)

  const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  await new Promise<void>((resolve, reject) => {
    const img = new Image()
    img.onload = () => { ctx.drawImage(img, 0, 0, cw, ch); URL.revokeObjectURL(url); resolve() }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('SVG rendering failed')) }
    img.src = url
  })
  if (markTrial) {
    // The chart always reserves 28 pt below the last row. Keep the trial
    // label in that margin, away from task names, dates and page numbers.
    ctx.fillStyle = '#65768d'
    ctx.font = `${10*dpi}px sans-serif`
    ctx.textAlign = 'center'
    ctx.fillText('跟踪甘特图 · 试用版', cw/2, ch-10*dpi)
  }
  return canvas
}

export async function exportToPng(
  tasks: Task[], dependencies: Dependency[], projectName: string,
  statusDate?: string | null, projectLines?: ProjectLine[],
  projectStartDate?: string | null, projectEndDate?: string | null,
  summaryIds?: ReadonlySet<string>, markTrial = false,
) {
  const chart = prepareChartData(tasks, dependencies, projectName, statusDate, projectLines, true, projectStartDate, projectEndDate, summaryIds)
  const height = MARGIN * 2 + TITLE_H + HDR_H + chart.rows.length * ROW_H
  if (height > 16384) throw new Error('当前任务过多，超出单张 PNG 的高度上限。请缩小导出范围，或使用分页 PDF。')
  const { svg, width } = buildSinglePageSvg(chart, height)
  const canvas = await svgToCanvas(svg, width, height, Math.min(2, 16384 / height), markTrial)
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
    value => value ? resolve(value) : reject(new Error('浏览器未能生成 PNG')), 'image/png'))
  saveAs(blob, (projectName || '甘特图') + '.png')
}

// ── Export as JPEG (single A4 page with key tasks) ─────────────────────
export async function exportToJpeg(
  tasks: Task[], dependencies: Dependency[], projectName: string,
  statusDate?: string | null, projectLines?: ProjectLine[],
  projectStartDate?: string | null, projectEndDate?: string | null,
  summaryIds?: ReadonlySet<string>,
) {
  const cd = prepareChartData(tasks, dependencies, projectName, statusDate, projectLines, false, projectStartDate, projectEndDate, summaryIds)
  const { svg, width, height } = buildSinglePageSvg(cd, Math.max(A4H, 2 * MARGIN + TITLE_H + HDR_H + cd.rows.length * ROW_H))
  const canvas = await svgToCanvas(svg, width, height, 3)
  const jpegData = canvas.toDataURL('image/jpeg', 0.92)
  const a = document.createElement('a')
  a.href = jpegData
  a.download = `${projectName || '甘特图'}_${new Date().toISOString().split('T')[0]}.jpg`
  a.click()
}

// ── Build one page SVG for multi-page export ──────────────────────────
function buildPageSvg(cd: ChartData, fromIdx: number, toIdx: number, pageNum: number, totalPages: number): string {
  const bodyY = TITLE_H + HDR_H

  const parts: string[] = []
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${A4W}" height="${A4H}" viewBox="0 0 ${A4W} ${A4H}" style="font-family:system-ui,-apple-system,sans-serif">`)
  parts.push(`<rect width="${A4W}" height="${A4H}" fill="white"/>`)
  parts.push(`<g transform="translate(${MARGIN},${MARGIN})">`)
  parts.push(renderHeader(cd))
  parts.push(renderRows(cd, fromIdx, toIdx, bodyY))
  // Page number
  if (totalPages > 1) {
    parts.push(`<text x="${CONTENT_W}" y="${A4H - MARGIN * 2 - 4}" text-anchor="end" font-size="8" fill="#9ca3af">${pageNum} / ${totalPages}</text>`)
  }
  parts.push('</g></svg>')
  return parts.join('\n')
}

// ── Export as PDF (multi-page, all tasks) ─────────────────────────────
export async function exportToPdf(
  tasks: Task[], dependencies: Dependency[], projectName: string,
  statusDate?: string | null, projectLines?: ProjectLine[],
  projectStartDate?: string | null, projectEndDate?: string | null,
  summaryIds?: ReadonlySet<string>, markTrial = false,
) {
  const cd = prepareChartData(tasks, dependencies, projectName, statusDate, projectLines, true, projectStartDate, projectEndDate, summaryIds)
  const dpi = 3

  // Calculate rows per page
  const pageBodyH = A4H - MARGIN * 2 - TITLE_H - HDR_H - 14 // room for page numbers
  const rowsPerPage = Math.max(Math.floor(pageBodyH / ROW_H), 6)
  const totalRows = cd.rows.length
  const totalPages = Math.max(Math.ceil(totalRows / rowsPerPage), 1)

  const { jsPDF } = await import('jspdf')
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' })

  for (let p = 0; p < totalPages; p++) {
    if (p > 0) pdf.addPage()
    const fromIdx = p * rowsPerPage
    const toIdx = Math.min(fromIdx + rowsPerPage, totalRows)
    const svg = buildPageSvg(cd, fromIdx, toIdx, p + 1, totalPages)
    const canvas = await svgToCanvas(svg, A4W, A4H, dpi, markTrial)
    const imgData = canvas.toDataURL('image/jpeg', 0.92)
    pdf.addImage(imgData, 'JPEG', 0, 0, A4W, A4H)
  }

  pdf.save(`${projectName || '甘特图'}_${new Date().toISOString().split('T')[0]}.pdf`)
}
