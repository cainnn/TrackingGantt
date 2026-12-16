import type { Pool, PoolClient } from 'pg'
import type { Dependency, Project, Task } from '../../types'
import type { TaskMeta } from '../projectWorkspace'
import { isHourlyProject } from '../projectPrecision'
import { waitingForPredecessors } from '../statusScheduling'

type Summary = Pick<Project,'id'|'progress_mode'|'time_granularity'|'status_date'> & {
  task_meta: Record<string,TaskMeta>
}

// A limited member and a filtered register may be missing whole dependency chains.
// Resolve the gate on the server, never include names or IDs of hidden predecessors.
export async function annotateAssignmentStatus(db:Pool|PoolClient, projects:Summary[], visible:Set<string>) {
  const active = projects.filter(p=>p.progress_mode==='auto' && p.status_date)
  if (!active.length || !visible.size) return
  const links = await db.query<Dependency>(`SELECT project_id,from_task_id,to_task_id,type,lag
    FROM dependencies WHERE project_id=ANY($1::uuid[]) AND active IS DISTINCT FROM false AND type=2`,
  [active.map(p=>p.id)])
  if (!links.rowCount) return
  const byProject = new Map<string,Dependency[]>()
  for (const link of links.rows) {
    if (!byProject.has(link.project_id)) byProject.set(link.project_id,[])
    byProject.get(link.project_id)!.push(link)
  }
  const nodes = await db.query<Task>(`SELECT id,project_id,parent_id,end_date,inactive,'前置任务' AS name
    FROM tasks WHERE project_id=ANY($1::uuid[]) AND NOT is_deleted`,[[...byProject.keys()]])
  const tasks = new Map<string,Task[]>()
  for (const t of nodes.rows) {
    if (!tasks.has(t.project_id)) tasks.set(t.project_id,[])
    tasks.get(t.project_id)!.push(t)
  }
  for (const p of active) {
    const deps = byProject.get(p.id)
    if (!deps) continue
    const waiting = waitingForPredecessors(tasks.get(p.id)??[],deps,p.status_date,isHourlyProject(p.time_granularity))
    for (const task of waiting.keys()) if (visible.has(task)) {
      p.task_meta[task] = {...p.task_meta[task],waitingFor:['前置任务']}
    }
  }
}
