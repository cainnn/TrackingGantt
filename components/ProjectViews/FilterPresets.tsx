'use client'

import { useState } from 'react'
import { MAX_FILTER_NAME, MAX_TASK_PRESETS, type SavedTaskFilter, type TaskFilterConditions } from '@/lib/taskFilterPresets'
import { normalizeWorkspaceFilters } from '@/lib/workspaceFilters'
import WorkspaceIcon from '../WorkspaceIcon'
import './filterPresets.css'

export type FilterLibrary = {
  presets: SavedTaskFilter[]
  save: (presets: SavedTaskFilter[]) => Promise<void>
}

function signature(value: TaskFilterConditions) {
  return JSON.stringify([value.query.trim(), normalizeWorkspaceFilters(value.filters), value.dateFilter])
}

export default function FilterPresets({ library, current, hasConditions, canFilterOverdue, onApply }: {
  library: FilterLibrary
  current: TaskFilterConditions
  hasConditions: boolean
  canFilterOverdue: boolean
  onApply: (value: SavedTaskFilter) => void
}) {
  const [mode, setMode] = useState<'save' | 'remove' | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { presets } = library
  const key = signature(current)
  const active = presets.find(entry => signature(entry) === key)
  const existing = presets.find(entry => entry.name.toLowerCase() === name.trim().toLowerCase())
  const full = !existing && presets.length >= MAX_TASK_PRESETS
  const target = mode === 'remove' && active?.name === name ? active : null
  const cancel = () => { setMode(null); setName(''); setError('') }

  async function persist(next: SavedTaskFilter[]) {
    setError('')
    setBusy(true)
    try {
      await library.save(next)
      cancel()
    } catch (err) {
      setError(err instanceof Error ? err.message : '筛选器未保存，请重试')
    } finally { setBusy(false) }
  }

  return <div className="task-presets" onKeyDown={e => {
    if (e.key === 'Escape' && mode && !e.nativeEvent.isComposing) {
      e.stopPropagation()
      e.preventDefault()
      cancel()
    }
  }}>
    <div className="preset-bar">
      {presets.length ? <select aria-label="已保存的筛选器" value={active?.name ?? ''} disabled={busy}
        onChange={event => {
          const saved = presets.find(entry => entry.name === event.target.value)
          if (saved) { cancel(); onApply(saved) }
        }}>
        <option value="" disabled>选择已保存的筛选器</option>
        {presets.map(entry => {
          const locked = !canFilterOverdue && entry.filters.overdueOnly
          return <option key={entry.name} disabled={locked} value={entry.name}>{entry.name}{locked ? ' · 需 Advanced' : ''}</option>
        })}
      </select> : <span>个人筛选器</span>}
      {active && <button type="button" className="preset-trash" title="删除筛选器" aria-label={'删除筛选器 '+active.name}
        disabled={busy} onClick={()=>{ setName(active.name); setMode('remove'); setError('') }}>
        <WorkspaceIcon name="trash" size={16}/></button>}
      <button type="button" disabled={!hasConditions || busy || !!active}
        title={active ? '这组条件已保存' : hasConditions ? '仅在本账号的当前项目中保存' : '请先设置筛选条件'}
        onClick={()=>{ setName(''); setMode('save'); setError('') }}>{active ? '已保存' : '保存筛选器'}</button>
    </div>
    {mode === 'save' && <form onSubmit={e => {
      e.preventDefault()
      if (!hasConditions || busy || full || !name.trim() || active) return
      const entry = { ...current, name:name.trim() }
      void persist(existing ? presets.map(item => item === existing ? entry : item) : [...presets,entry])
    }}>
      <input autoFocus required aria-label="筛选器名称" maxLength={MAX_FILTER_NAME} value={name} disabled={busy}
        placeholder="例如 本周待联调" onChange={e=>{setName(e.target.value);setError('')}}/>
      <p>{full ? '已达上限，可输入已有名称来更新条件。' : '仅自己可见，不改变甘特图布局。'}</p>
      <div className="preset-actions">
        <button type="button" disabled={busy} onClick={cancel}>取消</button>
        <button type="submit" disabled={!hasConditions || !name.trim() || busy || full || !!active}>
          {existing ? '替换同名筛选器' : '确认保存'}</button>
      </div>
    </form>}
    {target && <div className="preset-actions">
      <span>删除“{target.name}”？</span>
      <button type="button" disabled={busy} onClick={cancel}>取消</button>
      <button type="button" className="preset-delete" disabled={busy}
        onClick={()=>void persist(presets.filter(item => item !== target))}>确认删除</button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </div>
}
