'use client'

import { validReportedPercent } from '../projectProgress'
import * as XLSX from 'xlsx'
import { MIN_PER_DAY } from '../clientTime'
import type { TaskCustomField, TaskCustomValues } from '../../types'
import { CUSTOM_FIELDS_SHEET, normalizeCustomValue } from '../taskCustomFields'
import { restoreTaskAttributes, TASK_FIELDS_SHEET, type TaskFieldBinding } from '../taskAttributeTransfer'
import { excelCustomColumns } from './excelCustomFields'

const DEP_TYPE_MAP: Record<string, number> = { SS: 0, SF: 1, FS: 2, FF: 3 }

const CTYPE_REVERSE: Record<string, string> = {
  '无': 'none',
  '尽早': 'asap',
  '尽快': 'asap',
  '尽晚': 'alap',
  '必须于…开始': 'muststarton',
  '必须于…结束': 'mustfinishon',
  '不早于…开始': 'startnoearlierthan',
  '不早于…结束': 'finishnoearlierthan',
  '不迟于…开始': 'startnolaterthan',
  '不迟于…结束': 'finishnolaterthan',
  '不晚于…结束': 'finishnolaterthan',
}

export interface ImportTask {
  task_code: string
  level: number
  parent_task_code: string
  name: string
  assignee: string | null
  start_date: string | null
  end_date: string | null
  duration: number | null
  is_milestone: boolean
  auto_schedule: boolean
  note: string | null
  custom_fields?: TaskCustomField[]
  custom_values?: TaskCustomValues
  percent_done?: number | null
  constraint_type?: string | null
  constraint_date?: string | null
  rollup?: boolean
  inactive?: boolean
  project_boundary?: string | null
  status?: string | null
  deadline?: string | null
  baseline_end_date?: string | null
}

export interface ImportDep {
  from_task_code: string
  to_task_code: string
  type: number
  lag: number
  active?: boolean
}

// 返回 'YYYY-MM-DDTHH:mm:ss'（分钟级）。Excel 单元格若无时间，默认 00:00。
function fmtDt(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}` +
         `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function parseDateCell(v: unknown): string | null {
  if (!v) return null
  // Date object (from XLSX cellDates:true)
  if (typeof v === 'object' && v !== null && typeof (v as Date).getTime === 'function') {
    const d = v as Date
    if (isNaN(d.getTime())) return null
    return fmtDt(d)
  }
  const s = String(v).trim()
  if (!s) return null
  // 'YYYY-MM-DD' / 'YYYY-MM-DD HH:mm' / 'YYYY-MM-DDTHH:mm:ss' — 保留分钟
  const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/)
  if (m) {
    const hh = m[2] ?? '00', mm = m[3] ?? '00', ss = m[4] ?? '00'
    return `${m[1]}T${hh}:${mm}:${ss}`
  }
  // Excel serial number
  const n = Number(s)
  if (!isNaN(n) && n > 40000 && n < 60000) {
    return fmtDt(new Date((n - 25569) * 86400000))
  }
  const d = new Date(s)
  if (!isNaN(d.getTime())) return fmtDt(d)
  return null
}

// 表头单位优先于项目粒度；旧版“工期(分钟)”继续按分钟读取，无单位默认天。
function parseDurationCell(row: Record<string, unknown>): number | null {
  const minuteValue = row['工期(分钟)'] ?? row['工期（分钟）']
  const hourValue = row['工期(小时)'] ?? row['工期（小时）']
  const raw = hourValue ?? minuteValue ?? row['工期(天)'] ?? row['工期（天）'] ?? row['工期']
  if (raw == null || String(raw).trim() === '') return null
  const value = Number(raw)
  if (!Number.isFinite(value)) return 0
  return Math.round(value * (hourValue != null ? 60 : minuteValue != null ? 1 : MIN_PER_DAY))
}

// Parse predecessor strings like "3FS+2d,5SS-1d" or "!T-003FS+2d,T-005SS-1d"
// Leading "!" marks the dependency as disabled (active=false)
const PRED_RE = /(!?)([A-Za-z]*-?\d+)(SS|SF|FS|FF)?([+-]\d+(?:m|h|d)?)?/g

function parseLagValue(v: unknown, lagUnit: number): number {
  const s = String(v ?? '').trim()
  if (!s) return 0
  const m = s.match(/^([+-]?\d+)(m|h|d)?$/i)
  if (!m) {
    const n = Number(s)
    return Number.isFinite(n) ? Math.round(n * lagUnit) : 0
  }
  const n = Number(m[1])
  const unit = (m[2] ?? (lagUnit === 60 ? 'h' : lagUnit === 1 ? 'm' : 'd')).toLowerCase()
  if (unit === 'd') return n * 1440
  if (unit === 'h') return n * 60
  return n
}

function parsePredecessors(s: string, toTaskCode: string, lagUnit: number): ImportDep[] {
  if (!s || !s.trim()) return []
  const deps: ImportDep[] = []
  let m: RegExpExecArray | null
  PRED_RE.lastIndex = 0
  while ((m = PRED_RE.exec(s)) !== null) {
    const active = m[1] !== '!'
    const fromCode = m[2]
    const type = m[3] ? DEP_TYPE_MAP[m[3]] ?? 2 : 2
    const lag = m[4] ? parseLagValue(m[4], lagUnit) : 0
    deps.push({ from_task_code: fromCode, to_task_code: toTaskCode, type, lag, active })
  }
  return deps
}

export interface ImportProjectLine {
  name: string
  line_date: string
  color: string
  visible: boolean
}

export interface ParseResult {
  customFields?: TaskCustomField[]
  tasks: ImportTask[]
  dependencies: ImportDep[]
  statusDate?: string | null
  projectLines?: ImportProjectLine[]
}

export interface ImportValidationError {
  type: 'circular_parent' | 'circular_dep' | 'date_inverted' | 'date_invalid' | 'date_range' | 'orphan_parent' | 'dup_dep'
  message: string
  taskCodes?: string[]
}

/** 允许的最大日期跨度（天） */
const MAX_DATE_SPAN_DAYS = 3650 // ~10 年

/**
 * 校验解析后的导入数据，检测会导致渲染崩溃的问题。
 * 返回空数组表示数据合法。
 */
export function validateImportData(
  tasks: ImportTask[],
  dependencies: ImportDep[],
): ImportValidationError[] {
  const errors: ImportValidationError[] = []
  const codeSet = new Set(tasks.map(t => t.task_code))

  // ── 1. 检测父任务循环引用（A→B→C→A 会导致 flatRows walk 无限递归） ──
  {
    const parentMap = new Map<string, string>() // child → parent
    for (const t of tasks) {
      if (t.parent_task_code && codeSet.has(t.parent_task_code)) {
        parentMap.set(t.task_code, t.parent_task_code)
      }
    }
    const visited = new Set<string>()
    const inStack = new Set<string>()
    function dfs(code: string): string[] | null {
      if (inStack.has(code)) return [code] // 发现环，返回环的起点
      if (visited.has(code)) return null
      visited.add(code)
      inStack.add(code)
      const parent = parentMap.get(code)
      if (parent) {
        const cycle = dfs(parent)
        if (cycle) {
          cycle.push(code)
          return cycle
        }
      }
      inStack.delete(code)
      return null
    }
    for (const code of parentMap.keys()) {
      if (visited.has(code)) continue
      const cycle = dfs(code)
      if (cycle) {
        // 提取环中的实际循环部分
        const start = cycle[0]
        const startIdx = cycle.indexOf(start, 1)
        const ring = startIdx > 0 ? cycle.slice(0, startIdx + 1) : cycle
        const names = ring.map(c => tasks.find(t => t.task_code === c)?.name ?? c)
        errors.push({
          type: 'circular_parent',
          message: `父任务循环引用：${names.join(' → ')}`,
          taskCodes: ring,
        })
        break // 一个循环就足以阻止导入
      }
    }
  }

  // ── 2. 检测依赖循环（A→B→C→A 会导致关键路径计算异常） ──
  {
    const adj = new Map<string, string[]>()
    for (const d of dependencies) {
      if (!codeSet.has(d.from_task_code) || !codeSet.has(d.to_task_code)) continue
      if (!adj.has(d.from_task_code)) adj.set(d.from_task_code, [])
      adj.get(d.from_task_code)!.push(d.to_task_code)
    }
    const visited = new Set<string>()
    const inStack = new Set<string>()
    function dfs(code: string): string[] | null {
      if (inStack.has(code)) return [code]
      if (visited.has(code)) return null
      visited.add(code)
      inStack.add(code)
      for (const next of adj.get(code) ?? []) {
        const cycle = dfs(next)
        if (cycle) { cycle.push(code); return cycle }
      }
      inStack.delete(code)
      return null
    }
    for (const code of adj.keys()) {
      if (visited.has(code)) continue
      const cycle = dfs(code)
      if (cycle) {
        const start = cycle[0]
        const startIdx = cycle.indexOf(start, 1)
        const ring = startIdx > 0 ? cycle.slice(0, startIdx + 1).reverse() : cycle.reverse()
        const names = ring.map(c => tasks.find(t => t.task_code === c)?.name ?? c)
        errors.push({
          type: 'circular_dep',
          message: `依赖循环引用：${names.join(' → ')}`,
          taskCodes: ring,
        })
        break
      }
    }
  }

  // ── 3. 检测日期问题（分钟级：允许带时间） ──
  const VALID_DATE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/
  let globalMin: string | null = null
  let globalMax: string | null = null

  for (const t of tasks) {
    // 3a. 日期格式无效（parseDateCell 应已处理，但做二次检查）
    if (t.start_date && !VALID_DATE_RE.test(t.start_date)) {
      errors.push({
        type: 'date_invalid',
        message: `任务「${t.name}」(${t.task_code}) 开始日期格式无效：${t.start_date}`,
        taskCodes: [t.task_code],
      })
    }
    if (t.end_date && !VALID_DATE_RE.test(t.end_date)) {
      errors.push({
        type: 'date_invalid',
        message: `任务「${t.name}」(${t.task_code}) 结束日期格式无效：${t.end_date}`,
        taskCodes: [t.task_code],
      })
    }

    // 3b. 开始日期晚于结束日期（会导致任务条宽度为负）
    if (t.start_date && t.end_date && t.start_date > t.end_date) {
      errors.push({
        type: 'date_inverted',
        message: `任务「${t.name}」(${t.task_code}) 开始日期 ${t.start_date} 晚于结束日期 ${t.end_date}`,
        taskCodes: [t.task_code],
      })
    }

    // 记录全局日期范围
    if (t.start_date && VALID_DATE_RE.test(t.start_date)) {
      if (!globalMin || t.start_date < globalMin) globalMin = t.start_date
    }
    if (t.end_date && VALID_DATE_RE.test(t.end_date)) {
      if (!globalMax || t.end_date > globalMax) globalMax = t.end_date
    }
  }

  // 3c. 整体日期跨度过大（会导致 SVG 尺寸爆炸，浏览器卡死）
  if (globalMin && globalMax) {
    const minMs = new Date(globalMin + 'T00:00:00').getTime()
    const maxMs = new Date(globalMax + 'T00:00:00').getTime()
    const spanDays = Math.round((maxMs - minMs) / 86_400_000)
    if (spanDays > MAX_DATE_SPAN_DAYS) {
      errors.push({
        type: 'date_range',
        message: `任务日期跨度 ${spanDays} 天（${globalMin} ~ ${globalMax}）超过上限 ${MAX_DATE_SPAN_DAYS} 天，会导致渲染异常`,
      })
    }
  }

  // ── 4. 检测引用了不存在的父任务编码 ──
  for (const t of tasks) {
    if (t.parent_task_code && !codeSet.has(t.parent_task_code)) {
      errors.push({
        type: 'orphan_parent',
        message: `任务「${t.name}」(${t.task_code}) 引用了不存在的父任务编码 ${t.parent_task_code}`,
        taskCodes: [t.task_code],
      })
    }
  }

  return errors
}

export async function parseExcelFile(file: File, options: { isMinute?: boolean; customFields?: TaskCustomField[] } = {}): Promise<ParseResult> {
  const buf = await file.arrayBuffer()
  const wb = XLSX.read(buf, { cellDates: true })
  const taskSheet = wb.SheetNames.find(name => {
    if (name === CUSTOM_FIELDS_SHEET) return false
    const firstRow = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1 })[0] ?? []
    return firstRow.includes('任务名称') && firstRow.includes('任务编码')
  })
  if (!taskSheet) throw new Error('找不到含“任务编码”和“任务名称”的任务工作表')
  const ws = wb.Sheets[taskSheet]
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws)
  const displayRows = XLSX.utils.sheet_to_json<Record<string, string>>(ws, { raw: false })
  const metadata = wb.Sheets[CUSTOM_FIELDS_SHEET]
  const metadataColumns = metadata ? XLSX.utils.sheet_to_json<{ '列名': string; '配置': string }>(metadata) : []
  const headers = Array.from(XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1 })[0] ?? [], cell => String(cell ?? ''))
  const columns = excelCustomColumns(headers, metadataColumns, options.customFields)
  const customFields = columns.length ? columns.map(c => c.field) : undefined
  const bindingSheet = wb.Sheets[TASK_FIELDS_SHEET]
  const bindingRows = bindingSheet ? XLSX.utils.sheet_to_json<{ '任务编码': string; '序号'?: number; '归属': string }>(bindingSheet) : []
  const bindings = new Map<string, TaskFieldBinding>()
  const parts = new Map<string, Map<number, string>>()
  for (const row of bindingRows) {
    const code = String(row['任务编码'])
    const part = Number(row['序号'] ?? 1)
    if (!Number.isSafeInteger(part) || part < 1) throw new Error('Excel 任务属性归属的序号无效')
    if (!parts.has(code)) parts.set(code, new Map())
    if (parts.get(code)!.has(part)) throw new Error('Excel 任务属性归属中的任务编码和序号重复')
    parts.get(code)!.set(part, row['归属'])
  }
  for (const [code, chunks] of parts) {
    const sorted = [...chunks].sort((a, b) => a[0] - b[0])
    if (sorted.some(([part], i) => part !== i + 1)) throw new Error('Excel 任务属性归属信息不完整')
    bindings.set(code, JSON.parse(sorted.map(([, value]) => value).join('')))
  }
  // 未指定项目粒度时，延迟列沿用文件的分钟标注，否则默认天。
  const lagUnit = headers.some(h => ['工期(分钟)', '工期（分钟）'].includes(h)) ? 1
    : headers.some(h => ['工期(小时)', '工期（小时）'].includes(h)) ? 60
    : headers.some(h => ['工期(天)', '工期（天）'].includes(h)) ? MIN_PER_DAY
    : options.isMinute ? 60 : MIN_PER_DAY

  const tasks: ImportTask[] = []
  const dependencies: ImportDep[] = []

  for (const [rowIndex, row] of rows.entries()) {
    const name = String(row['任务名称'] ?? '').trim()
    if (!name) continue

    const taskCode = String(row['任务编码'] ?? '').trim()
    if (!taskCode) continue

    const percentCell = String(row['完成度'] ?? '').trim()
    const reported = percentCell === '' ? null : Number(percentCell)
    if (reported !== null && !validReportedPercent(reported)) throw new Error(`任务「${name}」完成度须为 0 至 100 的整数`)
    const rawParentCode = String(row['父任务编码'] ?? '').trim()
    const task: ImportTask = {
      task_code: taskCode,
      level: Number(row['层级']) || 1,
      // 防止自引用：父任务编码不能等于自身编码
      parent_task_code: rawParentCode === taskCode ? '' : rawParentCode,
      name,
      assignee: String(row['责任人'] ?? '').trim() || null,
      start_date: parseDateCell(row['开始日期']),
      end_date: parseDateCell(row['结束日期']),
      duration: parseDurationCell(row),
      is_milestone: String(row['里程碑'] ?? '').trim() === '是',
      auto_schedule: String(row['自动排程'] ?? '是').trim() !== '否',
      note: String(row['备注'] ?? '').trim() || null,
      ...((customFields || bindings.has(taskCode)) ? restoreTaskAttributes(Object.fromEntries(columns.map(column => {
        const raw = row[column.header]
        const field = column.field
        if (field.type === 'money' && typeof raw === 'number' && Math.abs(raw) >= 1e13) throw new Error(`任务「${name}」的「${field.name}」金额较大，请在 Excel 中改为文本以保留精度`)
        const value = field.type === 'date' && raw instanceof Date ? fmtDt(raw).slice(0, 10)
          : field.type === 'text' ? displayRows[rowIndex]?.[column.header] ?? '' : raw ?? ''
        return [field.id, normalizeCustomValue(value, field)]
      })), customFields ?? [], bindings.get(taskCode), !bindingSheet && !!metadata) : {}),
      percent_done: reported,
      constraint_type: (() => {
        const v = String(row['限制类型'] ?? '').trim()
        if (!v) return null
        return CTYPE_REVERSE[v] ?? v
      })(),
      constraint_date: parseDateCell(row['限制日期']),
      rollup: String(row['汇总'] ?? '').trim() === '是',
      inactive: String(row['非激活'] ?? '').trim() === '是',
      project_boundary: String(row['项目边界'] ?? '').trim() || null,
      // 状态为派生字段：由当前任务与项目固定基线重新计算，不从 Excel 读取
      status: null,
      deadline: parseDateCell(row['截止日期']),
      baseline_end_date: parseDateCell(row['基线结束']),
    }
    tasks.push(task)

    const predStr = String(row['前置依赖'] ?? '').trim()
    if (predStr) {
      const parsed = parsePredecessors(predStr, taskCode, lagUnit)
      // If a separate "延迟" column exists, use it to override lag for all deps
      const lagOverride = row['延迟']
      if (lagOverride != null && String(lagOverride).trim() !== '') {
        const lagVal = Number(lagOverride)
        if (!isNaN(lagVal)) {
          parsed.forEach(d => { d.lag = Math.round(lagVal * lagUnit) })
        }
      }
      dependencies.push(...parsed)
    }
  }

  // Parse optional "项目设置" sheet
  let statusDate: string | null = null
  const projectLines: ImportProjectLine[] = []
  const settingsSheet = wb.Sheets['项目设置']
  if (settingsSheet) {
    const settingsRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(settingsSheet)
    for (const row of settingsRows) {
      const type = String(row['类型'] ?? '').trim()
      if (type === '状态日期' || type === '状态时间') {
        statusDate = parseDateCell(row['日期'])
      } else if (type === '项目线') {
        const name = String(row['名称'] ?? '').trim()
        const lineDate = parseDateCell(row['日期'])
        if (name && lineDate) {
          projectLines.push({
            name,
            line_date: lineDate,
            color: String(row['颜色'] ?? '#f59e0b').trim() || '#f59e0b',
            visible: String(row['可见'] ?? '是').trim() !== '否',
          })
        }
      }
    }
  }

  return { tasks, dependencies, statusDate: statusDate || undefined, projectLines: projectLines.length > 0 ? projectLines : undefined, customFields }
}
