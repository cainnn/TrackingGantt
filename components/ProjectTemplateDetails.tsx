'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { teamRequest } from '@/lib/client/teamRequest'
import type { TemplateSummary } from '@/lib/projectTemplates'
import WorkspaceIcon from './WorkspaceIcon'

interface Props {
  template: TemplateSummary
  start: string
  disabled: boolean
  onStart: (value: string) => void
  onDelete: () => void
}

export default function ProjectTemplateDetails({ template, start, disabled, onStart, onDelete }: Props) {
  const [error, setError] = useState('')
  const [deleting, setDeleting] = useState(false)
  async function remove() {
    if (!confirm(`确定删除团队模板「${template.name}」？此操作无法撤销，已经创建的项目不受影响。`)) return
    setDeleting(true); setError('')
    try {
      const result = await teamRequest<{ deleted: boolean }>('/api/project-templates/' + template.id, { method: 'DELETE' })
      if (!result?.deleted) throw new Error('请刷新核对删除结果。')
      toast.success('已删除模板')
      onDelete()
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除模板失败，请重试。')
    } finally { setDeleting(false) }
  }
  return <section className="project-template-detail" aria-label="团队模板">
    <div>
      <h3><WorkspaceIcon name="template" size={17}/>{template.name}</h3>
      <p>{template.granularity === 'hour' ? '小时级' : '天级'} · {template.taskCount} 项任务（含 {template.milestoneCount} 个里程碑） · {template.dependencyCount} 条依赖</p>
      {template.description && <p className="template-description">{template.description}</p>}
      <button type="button" disabled={disabled || deleting} onClick={remove}>{deleting ? '正在删除…' : '删除模板'}</button>
      {error && <p role="alert">{error}</p>}
    </div>
    {template.startDate && <div>
      <label>计划开始日期<input type="date" min="0001-01-01" max="9999-12-31" disabled={disabled || deleting}
        value={start} onChange={e => onStart(e.target.value)}/></label>
      <p>原开始日为 {template.startDate}。留空沿用原日期。更改后，任务、限制、截止日期和项目线按自然日整体平移，休息日不自动顺延。</p>
    </div>}
  </section>
}
