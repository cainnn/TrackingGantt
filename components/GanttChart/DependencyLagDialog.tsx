'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import './dependencyLag.css'

interface Props {
  lag: number
  link: string
  readOnly: boolean
  onSave: (minutes: number) => void
  onRemove: () => void
  onClose: () => void
}

function hours(minutes: number) {
  return String(Number((minutes / 60).toFixed(6)))
}

export default function DependencyLagDialog({ lag, link, readOnly, onSave, onRemove, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const title = useId()
  const [value, setValue] = useState(() => hours(lag))
  const minutes = Math.sign(Number(value)) * Math.round(Math.abs(Number(value)) * 60)
  const valid = value.trim() !== '' && Number.isSafeInteger(minutes) && Math.abs(minutes) <= 2147483647

  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    if (!readOnly) { field.current?.focus(); field.current?.select() }
    return () => node.close()
  }, [readOnly])

  return createPortal(<dialog ref={dialog} className="dependency-lag-dialog" aria-labelledby={title}
    onCancel={e => { e.preventDefault(); onClose() }}
    onClick={e => { if (e.target === e.currentTarget) onClose() }}
    onKeyDown={e => e.stopPropagation()}>
    <form onSubmit={e => { e.preventDefault(); if (!readOnly && valid) onSave(minutes) }}>
      <header><h2 id={title}>设置任务所需的滞后/提前</h2><button type="button" aria-label="关闭依赖设置" onClick={onClose}>×</button></header>
      <p className="dependency-lag-link">{link}</p>
      <div className="dependency-lag-row"><label htmlFor={title+'-hours'}>自动调度间隔（小时）</label>
        <div className="dependency-lag-stepper">
          <button type="button" disabled={readOnly || !valid || minutes - 60 < -2147483647} aria-label="减少一小时" onClick={() => setValue(hours(minutes - 60))}>−</button>
          <input ref={field} id={title+'-hours'} type="number" step="any" value={value} readOnly={readOnly}
            aria-describedby={title+'-hint'} aria-invalid={!valid} onChange={e => setValue(e.target.value)}/>
          <button type="button" disabled={readOnly || !valid || minutes + 60 > 2147483647} aria-label="增加一小时" onClick={() => setValue(hours(minutes + 60))}>＋</button>
        </div>
      </div>
      <p className="dependency-lag-hint" id={title+'-hint'}>{valid ? '正数表示滞后，负数表示提前。小数小时按分钟保存。' : '请输入有效小时数。'}</p>
      <footer>{readOnly ? <button type="button" className="dependency-lag-save" onClick={onClose}>关闭</button> : <>
        <button type="button" className="dependency-lag-delete" onClick={onRemove}>删除依赖关系</button>
        <button type="submit" className="dependency-lag-save" disabled={!valid}>保存</button></>}</footer>
    </form>
  </dialog>, document.body)
}
