import type { Task } from '../types'
import { taskDays } from './projectWorkspace'

// Place intersecting tasks on distinct lanes, clipping multi-week tasks to each week.
export function calendarWeeks(tasks: Task[], start: number, weeks: number) {
  const spans = tasks.flatMap(task => {
    const span = taskDays(task)
    return span ? [{task,...span}] : []
  }).sort((a,b) => a.start-b.start || b.end-a.end || a.task.order_index-b.task.order_index)
  return Array.from({length:weeks}, (_,i) => {
    const first = start+i*7
    const laneEnds:number[] = []
    return spans.filter(s=>s.end>=first && s.start<first+7).map(span=>{
      const left = Math.max(first,span.start)-first, right = Math.min(first+6,span.end)-first
      const free = laneEnds.findIndex(end=>end<left)
      const lane = free<0 ? laneEnds.length : free
      laneEnds[lane]=right
      return {task:span.task,left,right,lane}
    })
  })
}
