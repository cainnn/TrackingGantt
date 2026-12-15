'use client'

import { useBenefit } from '@/lib/client/useBenefit'
import { useState } from 'react'
import { validateCalendar, WEEKDAYS, type WorkCalendar } from '@/lib/projectSettings'
import { workdayMinutes } from '@/lib/workCalendar'
import WorkspaceIcon from '../WorkspaceIcon'

function Hour({ label, value, end = false, change }: {
  label: string; value: number; end?: boolean; change: (n: number) => void
}) {
  return <label>{label}<select value={value} aria-label={label} onChange={e => change(Number(e.target.value))}>
    {Array.from({ length: 24 }, (_, i) => i + Number(end)).map(n => <option key={n} value={n}>{n}:00</option>)}
  </select></label>
}

export default function WorkWeekForm({ initial, onBack, onDone }: {
  initial: WorkCalendar; onBack: () => void; onDone: (value: WorkCalendar) => void
}) {
  const exceptions=useBenefit('exceptions')
  const [week, setWeek] = useState(initial)
  const change = (patch: Partial<WorkCalendar>) => setWeek(prev => ({ ...prev, ...patch }))
  const special = (index: number, patch: Partial<WorkCalendar['exceptions'][number]>) =>
    change({ exceptions: week.exceptions.map((e, i) => i === index ? { ...e, ...patch } : e) })
  let error = ''
  try { validateCalendar(week) } catch (e) { error = (e as Error).message }
  return <form className="work-week-form" onSubmit={e => {
    e.preventDefault()
    if (!error) onDone(validateCalendar(week))
  }}>
    <div className="settings-scroll">
      <fieldset><legend>工作日</legend>
        <div className="week-picker">{WEEKDAYS.map((name, day) => {
          const selected = week.weekdays.includes(day)
          return <button type="button" key={day} aria-label={name} aria-pressed={selected}
            onClick={() => change({ weekdays: selected ? week.weekdays.filter(n => n !== day) : [...week.weekdays, day].sort() })}>
            {name.slice(1)}</button>
        })}</div>
        <div className="week-presets">
          <button type="button" onClick={() => change({ weekdays: [1, 2, 3, 4, 5] })}>周一至周五</button>
          <button type="button" onClick={() => change({ weekdays: [0, 1, 2, 3, 4, 5, 6] })}>全周</button>
        </div>
      </fieldset>
      <fieldset><legend>工作时段</legend>
        <div className="week-hours">
          <Hour label="开始时间" value={week.startHour} change={startHour => change({ startHour })} />
          <Hour label="结束时间" value={week.endHour} end change={endHour => change({ endHour })} />
        </div>
        <label className="week-break"><input type="checkbox" checked={week.breakStart != null}
          disabled={week.breakStart == null && week.endHour - week.startHour < 3}
          onChange={e => {
            const start = Math.min(Math.max(12, week.startHour + 1), week.endHour - 2)
            change(e.target.checked ? { breakStart: start, breakEnd: start + 1 } : { breakStart: null, breakEnd: null })
          }} />设置休息时段</label>
        {week.breakStart != null && week.breakEnd != null && <div className="week-hours">
          <Hour label="休息开始" value={week.breakStart} change={breakStart => change({ breakStart })} />
          <Hour label="休息结束" value={week.breakEnd} end change={breakEnd => change({ breakEnd })} />
        </div>}
        {!error && <p className="week-total">每天 {workdayMinutes(week) / 60} 小时，每周 {week.weekdays.length * workdayMinutes(week) / 60} 小时</p>}
      </fieldset>
      <fieldset disabled={!exceptions}><legend>节假日与调休{!exceptions&&" · Advanced"}</legend>
        <p>特殊日期优先于每周的工作日。</p>
        {week.exceptions.map((item, index) => <div className="week-exception" key={index}>
          <input type="date" aria-label={'特殊日期 ' + (index + 1)} value={item.date}
            onChange={e => special(index, { date: e.target.value })} />
          <select aria-label={'日期类型 ' + (index + 1)} value={item.working ? 'work' : 'rest'}
            onChange={e => special(index, { working: e.target.value === 'work' })}>
            <option value="rest">休息</option><option value="work">上班</option>
          </select>
          <button type="button" aria-label={'删除特殊日期 ' + (index + 1)} onClick={() => change({ exceptions: week.exceptions.filter((_, i) => i !== index) })}><WorkspaceIcon name="close" size={16}/></button>
        </div>)}
        <button type="button" className="settings-link" disabled={week.exceptions.length >= 366}
          onClick={() => change({ exceptions: [...week.exceptions, { date: '', working: false }] })}>＋ 添加特殊日期</button>
      </fieldset>
    </div>
    <footer>{error && <p role="alert">{error}</p>}
      <div><button type="button" onClick={onBack}>取消</button><button type="submit" className="settings-primary" disabled={!!error}>确认工作周</button></div>
    </footer>
  </form>
}
