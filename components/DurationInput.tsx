'use client'
import { useId, useRef, type KeyboardEventHandler, type Ref } from 'react'
import { convertEntry, enteredHours, type DurationEntry, type DurationUnit } from '@/lib/durationEntry'
import { DURATION_STEPS, type ProjectSettings } from '@/lib/projectSettings'
import { workdayMinutes } from '@/lib/workCalendar'
import './duration-input.css'

interface Props {
  config: ProjectSettings
  entry: DurationEntry
  onChange: (next:DurationEntry) => void
  label: string
  id?: string
  disabled?: boolean
  compact?: boolean
  inputRef?: Ref<HTMLInputElement>
  onBlur?: () => void
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>
}

export default function DurationInput({config,entry,onChange,label,id,disabled,compact,inputRef,onBlur,onKeyDown}:Props) {
  const uid = useId()
  const container = useRef<HTMLDivElement>(null)
  const hours = enteredHours(entry,config)
  const perDay = workdayMinutes(config.calendar) / 60
  const invalid = !disabled && !!entry.value && hours == null
  const hint = invalid ? '请填写能折算为正整数小时的时长' :
    entry.unit === 'day' && hours ? '折合 ' + hours + ' 小时' : '1 天 = ' + perDay + ' 小时'
  const unit = DURATION_STEPS[entry.unit]
  const custom = config.durationStep === 'week' || config.durationStep === 'month'

  function switchUnit(next:DurationUnit) {
    onChange(convertEntry(entry, next, config))
    const input = container.current?.querySelector('input')
    input?.focus({preventScroll:true})
    input?.select()
  }
  return <div ref={container} className="duration-entry" data-compact={compact||undefined} title={hint}
    onBlur={e=>{if (!e.currentTarget.contains(e.relatedTarget)) onBlur?.()}}
    onClick={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()}>
    <div className="duration-controls">
      <input ref={inputRef} id={id??uid} name="duration" required autoFocus={compact} type="number"
        aria-label={label+'（'+unit+'）'} aria-invalid={invalid||undefined} aria-describedby={compact?undefined:uid+'-hint'}
        disabled={disabled} min={entry.unit==='hour'?1:0} step={entry.unit==='hour'?1:'any'}
        inputMode={entry.unit==='hour'?'numeric':'decimal'} value={entry.value} onFocus={e=>e.currentTarget.select()}
        onChange={e=>onChange({...entry,value:e.target.value})} onKeyDown={onKeyDown}/>
      <select aria-label={label+'单位'} name="durationUnit" value={entry.unit} disabled={disabled}
        onChange={e=>switchUnit(e.target.value as DurationUnit)}>
        <option value="day">天</option><option value="hour">小时</option>
        {custom&&<option value={config.durationStep}>{DURATION_STEPS[config.durationStep]}</option>}
      </select>
    </div>
    {!compact&&<div className="duration-conversion" data-invalid={invalid||undefined} id={uid+'-hint'} aria-live="polite">
      {hint}
    </div>}
  </div>
}
