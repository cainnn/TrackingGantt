'use client'

import { useMemo, useState } from 'react'
import type { ProgressMode, Task } from '../types'
import { computeTaskProgress, computeProjectProgressPercent, progressDate } from '../lib/projectProgress'

export default function ProjectOverview({ tasks, statusDate, progressMode, isMinute, onLocate }: {
  tasks: Task[]; statusDate: string | null; progressMode?:ProgressMode; isMinute: boolean; onLocate: (id: string) => void
}) {
  const [page, setPage] = useState(0)
  const [search, setSearch] = useState('')
  const summary = useMemo(() => {
    const active = tasks.filter(t => !t.is_deleted)
    const parents = new Set(active.map(t => t.parent_id))
    const leaves = active.filter(t => !parents.has(t.id))
    const at = progressDate(statusDate, isMinute)
    const rows = leaves.map(task => ({ task, progress: computeTaskProgress(task, at, progressMode) }))
    return { progress: computeProjectProgressPercent(active, at, progressMode), rows,
      completed: rows.filter(r => r.progress >= 100).length,
      started: rows.filter(r => r.progress > 0 && r.progress < 100).length }
  }, [tasks, statusDate, progressMode, isMinute])
  const filtered = summary.rows.filter(({ task }) => task.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  const pageCount = Math.max(1, Math.ceil(filtered.length / 50))
  const currentPage = Math.min(page, pageCount - 1)
  const pageRows = filtered.slice(currentPage * 50, (currentPage + 1) * 50)
  const date = (value: string | null) => value ? value.slice(0, isMinute ? 16 : 10).replace('T', ' ') : '未设置'
  return <section className="project-overview" aria-label="项目概览">
    <div className="overview-heading"><div><h2>项目进展</h2><p>{progressMode === 'manual' ? '按任务填报的完成比例汇总' : statusDate ? `截至 ${date(statusDate)}，按状态${isMinute ? '时间' : '日期'}计算` : '尚未设置状态日期，使用已记录的任务进度'}</p></div><span className="overview-badge">{isMinute ? '小时级' : '天级'}计划</span></div>
    <div className="overview-metrics">
      <div><span>项目进度</span><strong>{summary.progress}<small>%</small></strong><div className="workspace-progress-track"><i style={{ width: `${summary.progress}%` }} /></div></div>
      <div><span>叶子任务</span><strong>{summary.rows.length}</strong><small>不重复统计摘要任务</small></div>
      <div><span>进行中</span><strong>{summary.started}</strong><small>按所选状态日期</small></div>
      <div><span>已完成</span><strong>{summary.completed}</strong><small>按所选状态日期</small></div>
    </div>
    <div className="overview-task-list"><h3>任务进度</h3><p>点击任务返回甘特图定位。计划偏差请在「任务基线」中查看。</p>
      <div className="overview-list-controls"><input type="search" aria-label="搜索概览任务" placeholder="搜索任务名称…" value={search} onChange={e => { setSearch(e.target.value); setPage(0) }} /><span>{filtered.length} 个任务</span></div>
      {filtered.length ? <table><thead><tr><th>任务名称</th><th>负责人</th><th>开始</th><th>完成</th><th>进度</th></tr></thead><tbody>{pageRows.map(({ task, progress }) => <tr key={task.id}><td><button type="button" onClick={() => onLocate(task.id)}>{task.name}</button></td><td>{task.assignee || '未分配'}</td><td>{date(task.start_date)}</td><td>{date(task.end_date)}</td><td><div className="overview-row-progress"><div className="workspace-progress-track"><i style={{ width: `${progress}%` }} /></div><span>{progress}%</span></div></td></tr>)}</tbody></table> : <div className="workspace-empty">{search ? '没有匹配的任务。' : '暂无任务，在甘特图中新建任务即可开始跟踪。'}</div>}
      {pageCount > 1 && <div className="overview-pagination"><button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一页</button><span>{currentPage + 1} / {pageCount}</span><button type="button" disabled={currentPage === pageCount - 1} onClick={() => setPage(currentPage + 1)}>下一页</button></div>}
    </div>
  </section>
}
