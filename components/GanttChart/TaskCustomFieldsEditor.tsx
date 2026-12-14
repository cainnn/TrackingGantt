'use client'

import { useState } from 'react'
import type { TaskCustomField, TaskCustomFieldType } from '@/types'
import { CUSTOM_FIELD_TYPES, normalizeCustomFields } from '@/lib/taskCustomFields'
import { canAddListField, newListField } from '@/lib/projectTaskList'
import { uuid } from '@/lib/uuid'

type Props = {
  fields: TaskCustomField[]
  draft: TaskCustomField[]
  templates: TaskCustomField[]
  onApply: (fields: TaskCustomField[]) => void
  onDraftChange: (fields: TaskCustomField[]) => void
}

export function emptyTaskField(): TaskCustomField {
  return { id: uuid(), name: '', type: 'text' }
}

export default function TaskCustomFieldsEditor({ fields, draft, templates, onApply, onDraftChange }: Props) {
  const [error, setError] = useState('')
  const change = (next: TaskCustomField[]) => { onDraftChange(next); setError('') }
  const update = (id: string, patch: Partial<TaskCustomField>) =>
    change(draft.map(f => f.id === id ? { ...f, ...patch } : f))
  const available = templates.filter(f => canAddListField(draft, f))
  const apply = () => {
    try { onApply(normalizeCustomFields(draft, fields)) }
    catch (err) { setError(err instanceof Error ? err.message : '字段设置无效') }
  }
  return <div className="task-field-editor">
    <p>仅修改当前任务的字段。停用后保留原值，可随时启用。</p>
    {draft.map(field => {
      const existing = fields.some(f => f.id === field.id)
      return <div key={field.id} className="task-field-definition" data-archived={field.archived || undefined}>
        <label>字段名称
          <input aria-label="字段名称" value={field.name} maxLength={60}
            placeholder="输入字段名称" onChange={e => update(field.id, { name: e.target.value })} />
        </label>
        <label>类型
          <select aria-label={`${field.name || '新字段'}类型`} value={field.type} disabled={existing}
            onChange={e => update(field.id, { type: e.target.value as TaskCustomFieldType, options: e.target.value === 'select' ? ['选项一'] : undefined })}>
            {Object.entries(CUSTOM_FIELD_TYPES).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
        </label>
        <button type="button" className="field-remove" onClick={() => existing
          ? update(field.id, { archived: !field.archived }) : change(draft.filter(f => f.id !== field.id))}>
          {existing ? field.archived ? '启用' : '停用' : '移除'}
        </button>
        {field.type === 'select' && <label className="field-options">选项（每行一个）
          <textarea aria-label={field.name+'选项'} rows={2} value={field.options?.join('\n') ?? ''}
            onChange={e => update(field.id, { options: e.target.value.split('\n') })} /></label>}
        {(field.type === 'money' || field.type === 'number') && <label className="field-options">单位（选填）
          <input aria-label={field.name+'单位'} maxLength={12} value={field.unit ?? ''}
            onChange={e => update(field.id, { unit: e.target.value })} placeholder={field.type === 'money' ? '元' : '如台、件'} /></label>}
      </div>
    })}
    <div className="task-field-actions">
      <button type="button" disabled={draft.length >= 100} onClick={() => change([...draft, emptyTaskField()])}>＋ 新增字段</button>
      {available.length>0 && <select aria-label="复用列表字段" value="" onChange={e=>{
        const template=available[Number(e.target.value)]
        if (template && e.target.value) change([...draft, newListField(template, uuid())])
      }}>
        <option value="" disabled>复用列表字段</option>
        {available.map((field,i)=><option key={i} value={i}>{field.name}（{[CUSTOM_FIELD_TYPES[field.type],field.unit].filter(Boolean).join(' · ')}）</option>)}
      </select>}
      <button type="button" className="field-apply" onClick={apply}>完成设置</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </div>
}
