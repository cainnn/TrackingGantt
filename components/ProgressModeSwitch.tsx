'use client'

import { useId } from 'react'
import type { ProgressMode } from '@/types'

const options = [
  { value: 'auto', label: '自动计算', name: '按状态日期自动计算', hint: '到期任务自动完成，跨状态日期的任务按排期计算进度。保留手工填报值。' },
  { value: 'manual', label: '手工填报', name: '手工填报', hint: '按任务填报实际完成比例。调整状态日期不会改变填报值。' },
] as const

interface Props {
  value: ProgressMode
  onChange: (mode: ProgressMode) => void
  context: 'project' | 'review' | 'create'
  disabled?: boolean
}

/** One radio group per surface. In a review, the selection is a local draft until the version is saved. */
export default function ProgressModeSwitch({ value, onChange, context, disabled }: Props) {
  const id = useId()
  return <div className="progress-mode-control" data-mode-switch={context} role="radiogroup" aria-label="进度模式">
    <span className="progress-mode-caption" aria-hidden="true">进度模式</span>
    <div className="progress-mode-options">
      {options.map(option => <label key={option.value} title={option.name + '　' + option.hint}>
        <input type="radio" name={id} aria-label={option.name} value={option.value}
          checked={value === option.value} disabled={disabled} onChange={() => onChange(option.value)} />
        <span>
          <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor"
            strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {option.value === 'auto' ? <>
              <rect x="2.5" y="4" width="15" height="13.5" rx="2" />
              <path d="M6 2v4m8-4v4M3 8h14m-10 5 2 2 4-4"/>
            </> : <path d="m3 13 10-10a2.5 2.5 0 0 1 3.5 3.5l-10 10-4 1zM11 5l3.5 3.5M10 17h7"/>}
          </svg>
          {option.value === 'auto' && <span className="progress-mode-prefix">按状态日期</span>}{option.label}
        </span>
      </label>)}
    </div>
  </div>
}
