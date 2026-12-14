'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { teamRequest } from '@/lib/client/teamRequest'
import type { TemplateSummary } from '@/lib/projectTemplates'
import WorkspaceIcon from './WorkspaceIcon'
import YmdDateInput from './YmdDateInput'

interface Props {
  template: TemplateSummary
  start: string
  disabled: boolean
  onStart: (value: string) => void
  valid: boolean
  onValidityChange: (valid: boolean) => void
  onDelete: () => void
}

export default function ProjectTemplateDetails({ template, start, disabled, onStart, valid, onValidityChange, onDelete }: Props) {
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
      <button type="button" className="remove-template" disabled={disabled || deleting} onClick={remove}>{deleting ? '正在删除…' : '删除模板'}</button>
      {error && <p role="alert">{error}</p>}
    </div>
    {template.startDate && <div>
      <fieldset disabled={disabled || deleting}>
        <span>计划开始日期</span>
        <YmdDateInput ariaLabel="计划开始日期" value={start} min="0001-01-01" max="9999-12-31"
          onChange={e => onStart(e.target.value)} onValidityChange={onValidityChange}/>
      </fieldset>
      {!valid && <p role="alert">请填写有效的开始日期，或清空日期沿用原排期。</p>}
      <p>原开始日为 {template.startDate}。更改后，任务、限制、截止日期和项目线按自然日整体平移，休息日不自动顺延。</p>
    </div>}
  </section>
}
