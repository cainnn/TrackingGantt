'use client'

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { toast } from 'sonner'
import type { Task } from '@/types'
import { calendarEdit, type CalendarEdit } from '@/lib/calendarEdit'
import { cascadeDragSuccessors } from '@/lib/clientDragScheduling'
import { canEditTaskEnd } from '@/lib/clientTaskEdit'
import { useScheduleOptions } from '@/lib/client/useScheduleOptions'
import { useAppDispatch, useAppSelector } from '@/store/hooks'
import { labelDraftStep } from '@/store/draftHistory'
import { markDirty, setEditDescription, updateTasks } from '@/store/slices/tasksSlice'

type Gesture = { id:number; x:number; y:number; task:Task; edge:CalendarEdit; first:number; moved:boolean }

function cellAt(x:number,y:number) {
  const row = document.elementFromPoint(x,y)?.closest<HTMLElement>('[data-week-start]')
  if (!row) return null
  const bounds = row.getBoundingClientRect()
  return Number(row.dataset.weekStart) + Math.min(6, Math.max(0, Math.floor((x-bounds.x)*7 / bounds.width)))
}

export function useCalendarEdit(disabled:boolean) {
  const drag = useRef<Gesture|null>(null)
  const skipClick = useRef(false)
  const [preview,setPreview] = useState<{x:number;y:number;task:Task;day:number}|null>(null)
  const options = useScheduleOptions()
  const {tasks, dependencies, viewSnapshot} = useAppSelector(s=>s.tasks)
  const dispatch = useAppDispatch()
  const editable = (task:Task) => !disabled && !viewSnapshot && !task.inactive && !task.is_deleted
  const resizable = (task:Task) => editable(task) && !task.is_milestone &&
    (options.settings?.autoSchedule === false || canEditTaskEnd(task,dependencies))
  const change = (task:Task,edge:CalendarEdit,delta:number) => {
    if (!editable(task) || (edge==='end' && !resizable(task))) return null
    return calendarEdit(task,edge,delta,!!options.isMinute,options.settings?.calendar,options.settings?.autoSchedule!==false)
  }
  const commit = (original:Task,edge:CalendarEdit,delta:number) => {
    // A stale gesture cannot replace a concurrent edit or a freshly loaded plan.
    const current = tasks.find(t=>t.id===original.id)
    if (!current || current.start_date!==original.start_date || current.end_date!==original.end_date) return
    const next = change(current,edge,delta)
    if (!next) return
    const updates = cascadeDragSuccessors(tasks,dependencies,{[next.id]:next},[],options)
    const label = edge==='move' ? '在日历中移动任务' : '在日历中调整工期'
    dispatch(labelDraftStep({label,directTaskIds:[next.id]}))
    dispatch(updateTasks(Object.values(updates)))
    dispatch(markDirty([next.id]))
    dispatch(setEditDescription({taskId:next.id,description:label+'「'+next.name+'」'}))
    if (next.auto_schedule===false && current.auto_schedule!==false) toast.info('已改为手动排程，可以撤销')
  }
  const cancel = () => {
    if (drag.current?.moved) skipClick.current=true
    drag.current=null
    setPreview(null)
  }
  useEffect(()=>{
    const escape=(event:globalThis.KeyboardEvent)=>{
      if (drag.current && event.key==='Escape') {event.preventDefault();event.stopPropagation();cancel()}
    }
    window.addEventListener('keydown',escape,true)
    window.addEventListener('blur',cancel)
    return ()=>{window.removeEventListener('keydown',escape,true);window.removeEventListener('blur',cancel)}
  },[])
  const start = (e:PointerEvent<HTMLButtonElement>,task:Task) => {
    if (e.button!==0 || !e.isPrimary) return
    skipClick.current=false
    const edge = (e.target as Element).closest('[data-calendar-resize]') ? 'end' : 'move'
    // Preserve one-finger calendar scrolling on phones.
    if (!editable(task) || (e.pointerType==='touch' && edge==='move')) return
    const first = cellAt(e.clientX,e.clientY)
    if (first===null) return
    drag.current={id:e.pointerId,x:e.clientX,y:e.clientY,edge,first,task,moved:false}
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const motion = (e:PointerEvent<HTMLButtonElement>) => {
    const g=drag.current
    if (!g || g.id!==e.pointerId) return
    const x=e.clientX,y=e.clientY
    if (!g.moved && Math.hypot(x-g.x,y-g.y)<5) return
    g.moved=true
    const day=cellAt(x,y)
    const task=day===null ? null : change(g.task,g.edge,day-g.first)
    setPreview(task && day!==null ? {task,x,y,day} : null)
  }
  const release = (e:PointerEvent<HTMLButtonElement>) => {
    const g=drag.current
    if (!g || g.id!==e.pointerId) return
    const day=cellAt(e.clientX,e.clientY)
    cancel()
    if (g.moved && day!==null) commit(g.task,g.edge,day-g.first)
  }
  const key = (e:KeyboardEvent,task:Task) => {
    if (!editable(task) || drag.current || e.ctrlKey || e.metaKey || e.altKey || !['ArrowLeft','ArrowRight'].includes(e.key)) return
    e.preventDefault();e.stopPropagation()
    commit(task,e.shiftKey?'end':'move',e.key==='ArrowRight'?1:-1)
  }
  return {preview,editable,resizable,start,motion,release,cancel,key,skipClick}
}
