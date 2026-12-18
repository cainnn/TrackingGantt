'use client'

import { useContext, useMemo, useState } from 'react'
import { useAppSelector } from '@/store/hooks'
import { isHourlyProject } from '@/lib/projectPrecision'
import { TaskDetailWorkspace } from './TaskDetailWorkspace'
import WorkspaceIcon from '../WorkspaceIcon'

const relation = ['SS', 'SF', 'FS', 'FF']

function dependencyOffset(minutes: number, hourly: boolean) {
  const absolute = Math.abs(minutes)
  const amount = !hourly && absolute % 1440 === 0 ? absolute / 1440 + ' 天'
    : absolute % 60 === 0 ? absolute / 60 + ' 小时' : absolute + ' 分钟'
  return (minutes < 0 ? '提前 ' : '滞后 ') + amount
}

interface Props {
  id: string
  onClose: () => void
  blocked?: string
  onEdit?: (side: 'pred' | 'succ', dependencyId: string) => void
  activeEdits?: Record<string, boolean>
  lagEdits?: Record<string, number>
}

/** The same summary works for a live plan, read-only members and history.
 * A link requires both endpoints to be present in this user's visible tree. */
export default function TaskDependencySummary({id, onClose, blocked, onEdit, activeEdits, lagEdits}: Props) {
  const { locations, locate } = useContext(TaskDetailWorkspace)
  const tasks = useAppSelector(s => s.tasks.viewSnapshot?.tasks ?? s.tasks.tasks)
  const dependencies = useAppSelector(s => s.tasks.viewSnapshot?.dependencies ?? s.tasks.dependencies)
  const hourly = useAppSelector(s => isHourlyProject(s.project.currentProject?.time_granularity))
  const [expanded, setExpanded] = useState(false)
  const rows = useMemo(() => {
    const byId = new Map(tasks.map(task => [task.id, task]))
    return dependencies.flatMap(dep => {
      const incoming = dep.to_task_id === id
      if (!incoming && dep.from_task_id !== id) return []
      const other = incoming ? dep.from_task_id : dep.to_task_id
      const task = byId.get(other)
      const location = locations?.get(other)
      return task && location ? [{dep, incoming, task, location}] : []
    }).sort((a,b) => Number(b.incoming)-Number(a.incoming)
      || a.location.outline.localeCompare(b.location.outline,'en',{numeric:true}))
  }, [tasks, dependencies, locations, id])
  if (!rows.length || !locations?.has(id)) return null

  return <section className="detail-dependencies" aria-label="任务依赖">
    <header><h3>任务依赖 <span>{rows.length}</span></h3>
      {rows.length > 3 && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}>
        {expanded ? '收起' : '查看全部 ' + rows.length + ' 项'}</button>}
    </header>
    {(expanded ? rows : rows.slice(0,3)).map(({dep, incoming, task, location}) => {
      const direction = incoming ? '前置任务' : '后续任务'
      const active = activeEdits?.[dep.id] ?? dep.active ?? true
      const lag = lagEdits?.[dep.id]
      const minutes = lag == null ? dep.lag ?? 0 : Math.round(lag * (hourly ? 60 : 1440))
      const label = '#' + location.outline + ' ' + task.name
      const text = <>
        <span className="dependency-direction">{direction}</span>
        <span className="dependency-title">{label}</span>
        <span className="dependency-offset">{relation[dep.type]} · {dependencyOffset(minutes,hourly)}{!active && ' · 已停用'}</span>
      </>
      const title = [location.path, label].filter(Boolean).join(' › ')
      return <div className="dependency-entry" key={dep.id} data-direction={incoming?'pred':'succ'} data-active={active}>
        {onEdit ? <button className="dependency-info" type="button" title={'编辑'+direction+' · '+title}
          onClick={() => onEdit(incoming?'pred':'succ',dep.id)}>{text}</button>
          : <div className="dependency-info" title={title}>{text}</div>}
        {locate && <button className="dependency-locate" type="button" disabled={!!blocked} title={blocked || '在甘特图中定位 · '+title}
          aria-label={'在甘特图中定位'+direction+' '+label}
          onClick={() => { onClose(); locate(task.id) }}><WorkspaceIcon name="gantt" size={16}/>定位</button>}
      </div>
    })}
    {blocked && locate && <small>{blocked}</small>}
  </section>
}
