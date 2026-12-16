'use client'
import { isHourlyProject } from '../projectPrecision'
import { useAppDispatch, useAppSelector } from '@/store/hooks'
import { addTasks, markDirty, setSelectedIds } from '@/store/slices/tasksSlice'
import { getNowYmdHm, getTodayYmd } from '../statusDatePolicy'
import { newRootTask } from '../newRootTask'
import { acceptsStage, finishedStage, reportedPercent, type BoardStage, type TaskPriority } from '../projectWorkspace'

export type TaskTarget = { stage?: BoardStage; priority?: TaskPriority; assignee?: string; date?: string; milestone?: boolean }
export function useCreateProjectTask(projectId: string, statusDate: string | null) {
  const dispatch = useAppDispatch()
  const tasks = useAppSelector(s => s.tasks.tasks)
  const manual = useAppSelector(s => s.project.currentProject?.progress_mode === 'manual')
  const settings = useAppSelector(s => s.project.currentProject?.project_settings)
  const minute = useAppSelector(s => isHourlyProject(s.project.currentProject?.time_granularity))
  return (name: string, target: TaskTarget = {}) => {
    const reference = manual ? (minute ? getNowYmdHm() : getTodayYmd()) : statusDate
    const anchor = target.date ? target.date + (minute ? 'T09:00:00' : 'T00:00:00') : reference
    const task = newRootTask(projectId, tasks, anchor, minute, name.trim(), settings)
    if (target.stage) {
      task.initialStage = target.stage
      if (manual) task.percent_done = reportedPercent(target.stage, task.percent_done)
    }
    if (target.priority) task.initialPriority = target.priority
    if (target.assignee) task.assignee = target.assignee
    if (target.date) {
      task.constraint_type = 'startnoearlierthan'
      task.constraint_date = task.start_date
    }
    if (target.milestone) {
      // A zero-length item at the cutoff is already complete. Keep a new
      // open milestone on the following slot without changing the cutoff.
      if (target.stage && !manual && !finishedStage(target.stage) &&
          !acceptsStage({end_date:task.start_date},target.stage,statusDate)) {
        task.start_date=task.end_date
      }
      task.is_milestone = true
      task.end_date = task.start_date
      task.duration = 0
    }
    dispatch(addTasks([task]))
    dispatch(markDirty([task.id]))
    dispatch(setSelectedIds([task.id]))
  }
}
