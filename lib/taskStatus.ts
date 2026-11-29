import type { Task, PlanBaseline } from '../types'
import { taskScheduleVariance } from './planBaseline'
import { formatMinDuration } from './clientTime'

export type AutoStatus = 'notstarted' | 'normal' | 'started' | 'completed' | 'ahead' | 'late' | 'pushed'
export const STATUS_META: Record<AutoStatus, { label: string; color: string }> = {
  notstarted: { label: '未开始',   color: '#6b7280' },
  normal:     { label: '正常',     color: '#16a34a' },
  started:    { label: '进行中',   color: '#2563eb' },
  completed:  { label: '已完成',   color: '#16a34a' },
  ahead:      { label: '提前完成', color: '#059669' },
  pushed:     { label: '受影响',   color: '#f59e0b' },
  late:       { label: '延期',     color: '#dc2626' },
}

export function computeTaskStatus(
  t: Task,
  statusDate: Date | null,
  ctx?: {
    allTasks: Task[]
    deps: { from_task_id: string; to_task_id: string; active?: boolean; lag?: number }[]
    planBaseline?: PlanBaseline | null
    seqMap?: Map<string, number>  // 左列"编号"的 DFS 序号映射，用于归因显示
    isMinute?: boolean  // 项目粒度，影响归因里 duration 文字单位
  },
): { status: AutoStatus; reason: string } {
  const dayOnly = ctx?.isMinute === false
  const originals = new Map(ctx?.planBaseline?.tasks.map(task => [task.id, task]) ?? [])
  const varianceOf = (task: Task) => originals.has(task.id) ? taskScheduleVariance(task, originals.get(task.id)!) : null
  const variance = varianceOf(t)
  const isEndExtended = (task: Task) => (varianceOf(task)?.finish ?? 0) > 0
  const ref      = statusDate ?? new Date()
  const timePct  = timeBasedPercent(t, ref)
  // Stored percent belongs to the last save. Current dates and the status date
  // take precedence after an extension; timeBasedPercent handles missing dates.
  const progressStatus: AutoStatus = timePct >= 100 ? 'completed'
    : timePct > 0 ? 'started' : 'notstarted'
  if (!ctx?.planBaseline) return { status: progressStatus, reason: '尚未设置固定基线，无法判断提前或延期' }
  if (!variance) return { status: progressStatus, reason: '基线外新增任务，无可比较的基线日期和工期' }
  if (progressStatus === 'completed') {
    if ((variance.finish ?? 0) < 0) return { status: 'ahead', reason: '当前完成时间早于固定基线' }
    if ((variance.finish ?? 0) > 0) return { status: 'late', reason: '当前完成时间晚于固定基线；按状态日期已完成' }
    return { status: 'completed', reason: variance.finish == null ? '基线或当前完成时间缺失，无法判断完成偏差' : '' }
  }
  if (isEndExtended(t)) {
    // 沿有效依赖查找同样偏离固定基线的上游任务，给出关联线索。
    const started = !!(t.start_date && new Date(t.start_date) <= ref)
    if (ctx) {
      const byId = new Map(ctx.allTasks.map(x => [x.id, x] as const))
      const childrenOf = new Map<string, Task[]>()
      for (const x of ctx.allTasks) {
        if (!x.parent_id) continue
        if (!childrenOf.has(x.parent_id)) childrenOf.set(x.parent_id, [])
        childrenOf.get(x.parent_id)!.push(x)
      }
      const prevIds = new Set(originals.keys())
      const isNew = (id: string) => !!prevIds && !prevIds.has(id)
      const isDelaySource = (p: Task) => isEndExtended(p) || isNew(p.id)
      // 影响工期（分钟）：延期任务 = end - baseline；新增任务 = 自身 duration
      const endDeltaMins = (tk: Task): number => varianceOf(tk)?.finish ?? 0
      const impactOf = (p: Task): number => isNew(p.id) ? (p.duration ?? 0) : endDeltaMins(p)

      // 编号显示优先用左列 seq（可视位置）；没传 seqMap 时 fallback 到 task_code
      const displayCode = (p: Task): string => {
        const seq = ctx.seqMap?.get(p.id)
        return seq != null ? String(seq) : p.task_code
      }

      type Root = { name: string; code: string; kind: 'extended' | 'new'; impact: number }
      const rootsMap = new Map<string, Root>()
      const walkedUp = new Set<string>()
      const walkUp = (id: string) => {
        if (walkedUp.has(id)) return
        walkedUp.add(id)
        const inDeps = ctx.deps.filter(d => d.to_task_id === id && d.active !== false)
        for (const d of inDeps) {
          const p = byId.get(d.from_task_id)
          if (!p) continue
          if (isDelaySource(p)) {
            rootsMap.set(p.id, {
              name: p.name,
              code: displayCode(p),
              kind: isNew(p.id) ? 'new' : 'extended',
              impact: impactOf(p),
            })
          }
          walkUp(p.id)
        }
      }
      // 对当前任务自身走一次依赖链；若是汇总任务，再向下对每个后代都走一次
      walkUp(t.id)
      const walkedDown = new Set<string>()
      const walkDown = (id: string) => {
        if (walkedDown.has(id)) return
        walkedDown.add(id)
        const kids = childrenOf.get(id) ?? []
        for (const c of kids) {
          // 后代自身若是延期根源，也直接记入（支持"汇总任务下直接延期的子任务"这种场景）
          if (isDelaySource(c)) {
            rootsMap.set(c.id, {
              name: c.name,
              code: displayCode(c),
              kind: isNew(c.id) ? 'new' : 'extended',
              impact: impactOf(c),
            })
          }
          walkUp(c.id)
          walkDown(c.id)
        }
      }
      walkDown(t.id)

      // 过滤"真正根源"：没有更上游依赖的根源节点
      const trueRoots: Root[] = Array.from(rootsMap.entries()).filter(([id]) => {
        const check = new Set<string>()
        let hasUpstreamRoot = false
        const dfs = (curId: string) => {
          if (check.has(curId) || hasUpstreamRoot) return
          check.add(curId)
          const inDeps = ctx.deps.filter(d => d.to_task_id === curId && d.active !== false)
          for (const d of inDeps) {
            const p = byId.get(d.from_task_id)
            if (!p) continue
            if (rootsMap.has(p.id)) { hasUpstreamRoot = true; return }
            dfs(p.id)
          }
        }
        dfs(id)
        return !hasUpstreamRoot
      }).map(([, v]) => v)

      if (trueRoots.length > 0) {
        const reasonParts: string[] = []
        if (trueRoots.length > 0) {
          // 按影响工期从大到小排，只取最大的一个
          trueRoots.sort((a, b) => b.impact - a.impact)
          const top = trueRoots[0]
          const label = `${top.code} ${top.name}`
          const impactStr = top.impact !== 0 ? `（${formatMinDuration(top.impact, { signed: true, dayOnly })}）` : ''
          if (top.kind === 'new') {
            reasonParts.push(`上游有基线外新增任务「${label}」${impactStr}`)
          } else {
            reasonParts.push(`上游「${label}」也晚于固定基线${impactStr}`)
          }
        }
        if (!started) return { status: 'pushed', reason: reasonParts.join('; ') }
        return { status: 'late', reason: `${reasonParts.join('; ')}${(variance.duration ?? 0) > 0 ? '；自身工期也比基线增加' : ''}` }
      }
    }
    return { status: 'late', reason: (variance.duration ?? 0) > 0 ? '完成时间晚于固定基线，自身工期比基线增加' : '完成时间晚于固定基线，未确定单一上游原因' }
  }
  return { status: progressStatus, reason: variance.finish == null ? '基线或当前完成时间缺失，无法判断完成偏差' : '' }
}
function timeBasedPercent(task: Task, statusDate: Date | null): number {
  if (!statusDate || !task.start_date || !task.end_date) return task.percent_done ?? 0
  // 分钟级：直接按时间戳比较，不再 sod() 截断到日。
  const start = new Date(task.start_date)
  const end   = new Date(task.end_date)
  if (statusDate >= end)   return 100
  if (statusDate <= start) return 0
  const total = end.getTime() - start.getTime()
  if (total <= 0) return 100
  const done = statusDate.getTime() - start.getTime()
  return Math.round((done / total) * 100)
}
