'use client'

import { useAppSelector } from '@/store/hooks'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { saveAs } from 'file-saver'
import { authFetch } from '@/lib/client/authFetch'
import { prepareGanttExport, projectFilePayload, type GanttExportSource } from '@/lib/ganttExport'
import { progressDate } from '@/lib/projectProgress'
import WorkspaceIcon from '../WorkspaceIcon'

const formats = {
  xlsx: 'Excel 工作簿 (.xlsx)',
  pdf: 'PDF 分页图表 (.pdf)',
  png: 'PNG 完整图表 (.png)',
  jpeg: 'JPEG 重点任务 (.jpg)',
  mpp: 'Microsoft Project (.mpp)',
  xml: 'Microsoft Project XML (.xml)',
}
type Format = keyof typeof formats

async function download(plan: ReturnType<typeof prepareGanttExport>, format: Format, signal: AbortSignal, markTrial: boolean) {
  if (format === 'xlsx') {
    const { exportToExcel } = await import('@/lib/client/excelExport')
    await exportToExcel(plan.tasks, plan.dependencies, plan.name, plan.date, plan.lines, {
      customFields: plan.fields, planBaseline: plan.baseline, progressMode: plan.mode, settings: plan.settings, isMinute: plan.hourly, summaryIds: plan.summaryIds, taskNumbers: plan.taskNumbers,
    })
  } else if (format === 'mpp' || format === 'xml') {
    const result = await authFetch('/api/mpp/build?format=' + format, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(projectFilePayload(plan)), signal,
    })
    if (!result.ok || result.headers.get('content-type')?.includes('json')) {
      const data = await result.json().catch(() => null)
      throw new Error(data?.error || '未能生成 Project 文件，请重试。')
    }
    saveAs(await result.blob(), plan.name + '.' + format)
  } else {
    const { exportToPng, exportToPdf, exportToJpeg } = await import('@/lib/client/chartExport')
    const render = { png: exportToPng, pdf: exportToPdf, jpeg: exportToJpeg }[format]
    const marker = plan.mode === 'manual' && !plan.frozenProgress ? null : progressDate(plan.date, plan.hourly)
    await render(plan.tasks, plan.dependencies, plan.name, marker, plan.lines, plan.start, plan.end, plan.summaryIds, markTrial)
  }
}

export default function GanttExportDialog({ source, historical, dirty, allowProjectFiles, close }: {
  source: GanttExportSource
  historical: boolean
  dirty: boolean
  allowProjectFiles: boolean
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [scope, setScope] = useState<'all' | 'chart'>('all')
  const [format, setFormat] = useState<Format>('xlsx')
  const trial=useAppSelector(state=>state.auth.user?.subscription?.plan==='trial')
  const markTrial=trial && (format==='pdf'||format==='png')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const abort = useRef<AbortController | null>(null)
  useEffect(() => {
    dialog.current?.showModal()
    return () => abort.current?.abort()
  }, [])
  const all = source.tasks.filter(t => !t.is_deleted).length
  const rows = source.chartRows.length
  const submit = async () => {
    if (busy) return
    const controller = new AbortController()
    abort.current = controller
    setBusy(true)
    setError('')
    try {
      await download(prepareGanttExport(source, scope), format, controller.signal, markTrial)
      dialog.current?.close()
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '导出失败，请重试。')
    } finally {
      setBusy(false)
    }
  }

  return createPortal(<dialog ref={dialog} className="gantt-export-dialog" aria-label="导出甘特图" onClose={close}>
    <header>
      <h2>导出甘特图</h2>
      <button type="button" aria-label="关闭导出" onClick={() => dialog.current?.close()}><WorkspaceIcon name="close" /></button>
    </header>
    <h3>{source.name}</h3>
    <p>{historical ? '仅导出当前查看的历史版本。' : dirty ? '包含尚未保存的更改，导出不会保存计划。' : '下载当前计划的副本。'}</p>
    <fieldset disabled={busy}>
      <legend>导出范围</legend>
      <label><input type="radio" name="scope" value="all" checked={scope === 'all'} onChange={() => setScope('all')} />
        整个项目 <span>{all} 项任务</span></label>
      <label><input type="radio" name="scope" value="chart" checked={scope === 'chart'} onChange={() => setScope('chart')} />
        当前图表 <span>{rows} 项任务</span></label>
      <p>{scope === 'chart' ? '按当前排序导出，排除被筛选和折叠隐藏的任务。' : '包含被筛选和折叠隐藏的任务。'}</p>
      <label className="gantt-export-format">文件格式
        <select aria-label="文件格式" value={format} onChange={event => setFormat(event.target.value as Format)}>
          {Object.entries(formats).filter(([key]) => allowProjectFiles || !['mpp','xml'].includes(key))
            .map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select>
      </label>
      {markTrial&&<p className="gantt-trial-note">试用期导出的 PDF 和 PNG 会在页脚标注「跟踪甘特图 · 试用版」。</p>}
    </fieldset>
    {error && <p role="alert">{error}</p>}
    <footer>
      <button type="button" onClick={() => dialog.current?.close()}>取消</button>
      <button type="button" data-action="download-plan" disabled={busy || !(scope === 'all' ? all : rows)}
        onClick={() => void submit()}>{busy ? '正在生成…' : '下载文件'}</button>
    </footer>
  </dialog>, document.body)
}
