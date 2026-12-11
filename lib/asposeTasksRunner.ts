import { spawn } from 'node:child_process'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { TaskCustomField, TaskCustomValues, TimeGranularity } from '../types'
import { normalizeCustomFields } from './taskCustomFields'
import { prepareTaskAttributeTransfer, restoreTaskAttributes, type TaskFieldBinding } from './taskAttributeTransfer'

const CLI_DIR = path.join(process.cwd(), 'aspose-tasks-cli', 'publish')
const CLI_BIN = path.join(CLI_DIR, 'aspose-tasks-cli')
const CLI_DLL = path.join(CLI_DIR, 'aspose-tasks-cli.dll')
/**
 * License 路径解析顺序：
 *   1. ASPOSE_TASKS_LICENSE 环境变量
 *   2. <cwd>/aspose/Aspose.Total.lic（VPS 部署约定）
 *   3. 留空 → CLI 自身的 evaluation 模式
 */
const LICENSE_ENV =
  process.env.ASPOSE_TASKS_LICENSE ??
  path.join(process.cwd(), 'aspose', 'Aspose.Total.lic')

/** Aspose CLI 子进程超时（毫秒）。VPS 写 MPP 大文件较慢，给 5 分钟。*/
const RUNNER_TIMEOUT_MS = 300_000

export interface ImportResult {
  tasks: ImportTaskDto[]
  dependencies: ImportDepDto[]
  status_date: string | null
  project_lines?: ImportProjectLineDto[]
  custom_fields?: TaskCustomField[]
  time_granularity?: TimeGranularity
}

export interface ImportTaskDto {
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
  custom_values?: TaskCustomValues
  custom_fields?: TaskCustomField[]
  custom_field_binding?: TaskFieldBinding | null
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

export interface ImportDepDto {
  from_task_code: string
  to_task_code: string
  type: number
  lag: number
  active?: boolean
}

export interface ImportProjectLineDto {
  name: string
  line_date: string
  color: string
  visible: boolean
}

export interface ExportTaskDto {
  task_code: string
  parent_task_code: string | null
  name: string
  start_date: string | null
  end_date: string | null
  duration: number | null
  percent_done: number | null
  is_milestone: boolean
  auto_schedule: boolean
  note: string | null
  assignee?: string | null
  custom_values?: TaskCustomValues
  custom_fields?: TaskCustomField[]
  constraint_type: string | null
  constraint_date: string | null
  rollup: boolean
  inactive: boolean
  deadline: string | null
  order_index: number
}

export interface ExportDepDto {
  from_task_code: string
  to_task_code: string
  type: number
  lag: number
  active?: boolean
}

export interface ExportPayload {
  name: string
  start_date: string | null
  end_date: string | null
  status_date: string | null
  tasks: ExportTaskDto[]
  dependencies: ExportDepDto[]
  custom_fields?: TaskCustomField[]
  time_granularity?: TimeGranularity
  project_lines?: ImportProjectLineDto[]
}

interface RunResult { stdout: string; stderr: string }

async function runCli(args: string[]): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const useBinary = !process.env.ASPOSE_FORCE_DOTNET
    const cmd = useBinary ? CLI_BIN : 'dotnet'
    const cmdArgs = useBinary ? args : [CLI_DLL, ...args]

    const child = spawn(cmd, cmdArgs, {
      env: { ...process.env, ASPOSE_TASKS_LICENSE: LICENSE_ENV },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    const out: Buffer[] = []
    const err: Buffer[] = []
    child.stdout.on('data', c => out.push(c))
    child.stderr.on('data', c => err.push(c))

    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`aspose-tasks-cli timeout after ${RUNNER_TIMEOUT_MS}ms`))
    }, RUNNER_TIMEOUT_MS)

    child.on('error', e => { clearTimeout(timer); reject(e) })
    child.on('close', code => {
      clearTimeout(timer)
      const stdout = Buffer.concat(out).toString('utf-8')
      const stderr = Buffer.concat(err).toString('utf-8')
      if (code !== 0) {
        reject(new Error(`aspose-tasks-cli exited ${code}: ${stderr || stdout}`))
        return
      }
      resolve({ stdout, stderr })
    })
  })
}

export async function importMpp(mppBuffer: Buffer): Promise<ImportResult> {
  const dir = await mkdtemp(path.join(tmpdir(), 'aspose-mpp-'))
  const inPath = path.join(dir, 'in.mpp')
  try {
    await writeFile(inPath, mppBuffer)
    const { stdout } = await runCli(['import', inPath])
    const result = JSON.parse(stdout) as ImportResult
    result.custom_fields = normalizeCustomFields(result.custom_fields ?? [])
    result.tasks = result.tasks.map(({ custom_field_binding, ...task }) => ({ ...task,
      ...restoreTaskAttributes(task.custom_values ?? {}, result.custom_fields!, custom_field_binding),
    }))
    return result
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

export async function exportMpp(payload: ExportPayload, format: 'mpp' | 'xml' = 'mpp'): Promise<Buffer> {
  const dir = await mkdtemp(path.join(tmpdir(), 'aspose-mpp-'))
  const inJson = path.join(dir, 'in.json')
  const output = path.join(dir, 'out.' + format)
  try {
    const transfer = prepareTaskAttributeTransfer(payload.tasks, normalizeCustomFields(payload.custom_fields ?? []))
    await writeFile(inJson, JSON.stringify({ ...payload, custom_fields: transfer.fields, tasks: transfer.tasks }))
    await runCli(['export', inJson, output])
    return await readFile(output)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
