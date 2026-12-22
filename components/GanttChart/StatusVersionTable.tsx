'use client'

import { useMemo, useState } from 'react'
import { BOARD_STAGES } from '@/lib/projectWorkspace'
import { statusDateLabel, type StatusRecord, type StatusSnapshot, type StatusSummary } from '@/lib/statusVersion'
import type { Task } from '@/types'

export const PAGE_SIZE = 40

export function PageButtons({ size, index, change }: { size: number; index: number; change: (index: number) => void }) {
  const pages = Math.ceil(size / PAGE_SIZE)
  if (pages <= 1) return null
  return <div className="sv-pager">
    <button type="button" onClick={() => change(index - 1)} disabled={index <= 0}>上一页</button>
    <span>{index + 1} / {pages}</span>
    <button type="button" onClick={() => change(index + 1)} disabled={index >= pages - 1}>下一页</button>
  </div>
}

export function StatusTaskName({ task, names, detail }: { task: Task; names: string[]; detail?: string }) {
  const secondary = [...names, detail].filter(Boolean).join(' · ')
  return <div className="sv-task">
    <span><span className="sv-code">{task.task_code}</span>{task.name}</span>
    {secondary && <small>{secondary}</small>}
  </div>
}

export function matchTask(task: Task, names: string[], text: string) {
  return [task.name, task.task_code, ...names].join(' ').toLowerCase().includes(text.trim().toLowerCase())
}

function statusLabel(record: StatusRecord) {
  if (record.kind === 'inactive') return '已停用'
  if (record.kind === 'summary') return '摘要'
  if (record.driver?.waiting) return '等待前置'
  if (record.check) return record.check.completed ? '已完成' : '未完成'
  if (record.moved) return '关联顺延'
  return BOARD_STAGES[record.stage]
}

export function StatusVersionTable({ summary, snapshot, preview = false }: {
  summary: StatusSummary
  snapshot: StatusSnapshot
  preview?: boolean
}) {
  const { hourly, total, shifted, completed, unfinished, progress, mode } = summary
  const [filter, setFilter] = useState(preview && (unfinished || shifted) ? 'changes' : 'all')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const byId = useMemo(() => new Map(snapshot.tasks.map(t => [t.id, t])), [snapshot.tasks])
  const original = useMemo(() => new Map(snapshot.planBaseline?.tasks.map(t => [t.id, t.end_date])), [snapshot.planBaseline])
  const rows = useMemo(() => snapshot.records.filter(r => {
    const task = byId.get(r.taskId)
    if (!task || !matchTask(task, r.assignees, query)) return false
    if (filter === 'changes') return r.moved || r.beforePercent !== r.percent || !!r.previousStage || !!r.driver?.waiting
    if (filter === 'due') return !!r.check || !!r.driver?.deferred
    if (filter === 'deferred') return !!r.driver?.deferred
    if (filter === 'unfinished') return r.check?.completed === false || !!r.driver?.deferred
    return true
  }), [byId, snapshot.records, query, filter])
  const date = (v: string | null | undefined) => statusDateLabel(v, hourly || (!!v && v.slice(11, 16) !== '00:00' && v.length > 10))
  const pageIndex = Math.min(page, Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1))
  return <>
    <div className="sv-summary">
      <span className="sv-progress">项目进度 <b>{progress}%</b></span>
      <span>{mode === 'manual' ? '普通模式' : '状态日期模式'}</span>
      <span>完成 <b>{completed} / {total}</b></span>
      <span>到期未完成 <b>{unfinished}</b></span>
      {!!summary.deferred && <span>{shifted ? '其中随前置顺延' : '其中等待前置'} <b>{summary.deferred}</b></span>}
      {shifted > 0 && <span>关联顺延 <b>{shifted}</b></span>}
      <span>基线 <strong>{summary.baselineName || '未设置'}</strong></span>
    </div>
    <div className="sv-tools">
      <select aria-label="版本任务范围" value={filter} onChange={e => { setFilter(e.target.value); setPage(0) }}>
        <option value="all">全部任务（含摘要）</option>
        <option value="due">本次到期</option>
        <option value="unfinished">到期未完成</option>
        {!!summary.deferred && <option value="deferred">{shifted ? '到期后随前置顺延' : '到期仍等待前置'}</option>}
        <option value="changes">排期或进度变动、等待前置</option>
      </select>
      <input type="search" placeholder="搜索任务或分配人员" aria-label="搜索版本任务" value={query}
        onChange={e => { setQuery(e.target.value); setPage(0) }} />
      <span>共 {rows.length} 行</span>
      <PageButtons size={rows.length} index={pageIndex} change={setPage} />
    </div>
    <div className="sv-scroll" key={pageIndex}>
      <table className="sv-table sv-detail-table">
        <thead><tr><th>任务名称</th><th>状态</th><th>进度</th><th>剩余工期</th>
          <th>核对前完成</th><th>更新后完成</th>{snapshot.planBaseline && <th>基线完成</th>}</tr></thead>
        <tbody>{rows.slice(pageIndex * PAGE_SIZE, (pageIndex + 1) * PAGE_SIZE).map(r => {
          const task = byId.get(r.taskId)!
          const changedStart = date(r.beforeStart) !== date(task.start_date)
          return <tr key={r.taskId} data-status-record={task.id}>
            <td><StatusTaskName task={task} names={r.assignees} detail={r.kind === 'milestone' ? '里程碑' : undefined} />
              {r.driver && <small className="sv-sub">前置「{r.driver.predecessors.join('、')}」</small>}
              {r.check?.note && <div className="sv-row-note">{r.check.note}</div>}
            </td>
            <td data-title="状态"><span className="sv-pill" data-kind={r.driver?.waiting ? 'moved' : r.check ? r.check.completed ? 'done' : 'late' : r.moved ? 'moved' : ''}>{statusLabel(r)}</span>
              {r.previousStage && <small className="sv-sub">原为{BOARD_STAGES[r.previousStage]}</small>}</td>
            <td data-title="进度">{r.beforePercent !== r.percent && <small>{r.beforePercent}% → </small>}{r.percent}%</td>
            <td data-title="剩余工期" data-collapse={!r.check?.remaining || undefined}>{r.check?.remaining ? r.check.remaining + (hourly ? ' 小时' : ' 天') : '—'}</td>
            <td data-title="核对前完成">{date(r.beforeEnd)}{changedStart && <small className="sv-sub">起 {date(r.beforeStart)}</small>}</td>
            <td data-title="更新后完成" className={r.moved ? 'sv-updated' : ''}>{date(task.end_date)}
              {r.driver?.waiting && !r.moved && <small className="sv-sub">保留原排期</small>}
              {changedStart && <small className="sv-sub">起 {date(task.start_date)}</small>}</td>
            {snapshot.planBaseline && <td data-title="基线完成">{date(original.get(task.id))}</td>}
          </tr>
        })}</tbody>
      </table>
      {!rows.length && <div className="sv-empty">没有符合条件的任务</div>}
    </div>
  </>
}
