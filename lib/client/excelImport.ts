'use client'

import { validReportedPercent } from '../projectProgress'
import * as XLSX from 'xlsx'
import { MIN_PER_DAY } from '../clientTime'
import type { ImportTask, ImportDep, ImportProjectLine, ParseResult } from '../importPlan'
import type { TaskCustomField } from '../../types'
import { CUSTOM_FIELDS_SHEET, normalizeCustomValue } from '../taskCustomFields'
import { restoreTaskAttributes, TASK_FIELDS_SHEET, type TaskFieldBinding } from '../taskAttributeTransfer'
import { excelCustomColumns } from './excelCustomFields'

const DEP_TYPE_MAP: Record<string, number> = { SS: 0, SF: 1, FS: 2, FF: 3 }

export const CTYPE_REVERSE: Record<string, string> = {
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

// 返回 'YYYY-MM-DDTHH:mm:ss'（分钟级）。Excel 单元格若无时间，默认 00:00。
function fmtDt(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}` +
         `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function excelSerial(value: number, date1904 = false): string | null {
  if (!Number.isFinite(value) || value < 0 || value >= 2958466) return null
  const d = XLSX.SSF.parse_date_code(Math.round(value * 86400) / 86400, { date1904 })
  if (!d) return null
  const pad = (n: number) => String(n).padStart(2, '0')
  const time = [d.H, d.M, d.S].map(pad).join(':')
  return value < 1 && !date1904 ? time : [d.y, pad(d.m), pad(d.d)].join('-') + 'T' + time
}

function parseDateCell(v: unknown, date1904 = false): string | null {
  if (typeof v === 'number') return excelSerial(v, date1904)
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
    return excelSerial(n, date1904)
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

export type { ImportTask, ImportDep, ImportProjectLine, ParseResult, ImportValidationError } from '../importPlan'
export { validateImportData } from '../importPlan'

export async function parseExcelFile(file: File, options: { isMinute?: boolean; customFields?: TaskCustomField[] } = {}): Promise<ParseResult> {
  const buf = await file.arrayBuffer()
  const wb = XLSX.read(buf, { cellDates: false })
  const taskSheet = wb.SheetNames.find(name => {
    if (name === CUSTOM_FIELDS_SHEET) return false
    const firstRow = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1 })[0] ?? []
    return firstRow.includes('任务名称') && firstRow.includes('任务编码')
  })
  if (!taskSheet) throw new Error('找不到含“任务编码”和“任务名称”的任务工作表')
  const ws = wb.Sheets[taskSheet]
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws)
  const displayRows = XLSX.utils.sheet_to_json<Record<string, string>>(ws, { raw: false })
  const { metadataColumns, bindings, bindingSheet, metadata } = readExcelMetadata(wb)
  const headers = Array.from(XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1 })[0] ?? [], cell => String(cell ?? ''))
  const columns = excelCustomColumns(headers, metadataColumns, options.customFields)
  const customFields = columns.length ? columns.map(c => c.field) : undefined
  const dateCell = (v: unknown) => parseDateCell(v, !!wb.Workbook?.WBProps?.date1904)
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
      start_date: dateCell(row['开始日期']),
      end_date: dateCell(row['结束日期']),
      duration: parseDurationCell(row),
      is_milestone: String(row['里程碑'] ?? '').trim() === '是',
      auto_schedule: String(row['自动排程'] ?? '是').trim() !== '否',
      note: String(row['备注'] ?? '').trim() || null,
      ...((customFields || bindings.has(taskCode)) ? restoreTaskAttributes(Object.fromEntries(columns.map(column => {
        const raw = row[column.header]
        const field = column.field
        if (field.type === 'money' && typeof raw === 'number' && Math.abs(raw) >= 1e13) throw new Error(`任务「${name}」的「${field.name}」金额较大，请在 Excel 中改为文本以保留精度`)
        const value = field.type === 'date' && (raw instanceof Date || typeof raw === 'number') ? dateCell(raw)?.slice(0, 10)
          : field.type === 'text' ? displayRows[rowIndex]?.[column.header] ?? '' : raw ?? ''
        return [field.id, normalizeCustomValue(value, field)]
      })), customFields ?? [], bindings.get(taskCode), !bindingSheet && !!metadata) : {}),
      percent_done: reported,
      constraint_type: (() => {
        const v = String(row['限制类型'] ?? '').trim()
        if (!v) return null
        return CTYPE_REVERSE[v] ?? v
      })(),
      constraint_date: dateCell(row['限制日期']),
      rollup: String(row['汇总'] ?? '').trim() === '是',
      inactive: String(row['非激活'] ?? '').trim() === '是',
      project_boundary: String(row['项目边界'] ?? '').trim() || null,
      // 状态为派生字段：由当前任务与项目固定基线重新计算，不从 Excel 读取
      status: null,
      deadline: dateCell(row['截止日期']),
      baseline_end_date: dateCell(row['基线结束']),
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

  return { tasks, dependencies, ...readProjectSettings(wb), customFields }
}

export function readExcelMetadata(wb: XLSX.WorkBook) {
  const metadata = wb.Sheets[CUSTOM_FIELDS_SHEET]
  const metadataColumns = metadata ? XLSX.utils.sheet_to_json<{ '列名': string; '配置': string }>(metadata) : []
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
  return { metadataColumns, bindings, bindingSheet, metadata }
}

export function readProjectSettings(wb: XLSX.WorkBook) {
  const dateCell = (v: unknown) => parseDateCell(v, !!wb.Workbook?.WBProps?.date1904)
  let statusDate: string | null = null
  const projectLines: ImportProjectLine[] = []
  const settingsSheet = wb.Sheets['项目设置']
  if (settingsSheet) {
    const settingsRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(settingsSheet)
    for (const row of settingsRows) {
      const type = String(row['类型'] ?? '').trim()
      if (type === '状态日期' || type === '状态时间') {
        statusDate = dateCell(row['日期'])
      } else if (type === '项目线') {
        const name = String(row['名称'] ?? '').trim()
        const lineDate = dateCell(row['日期'])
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

  return { statusDate: statusDate || undefined, projectLines: projectLines.length > 0 ? projectLines : undefined }
}
