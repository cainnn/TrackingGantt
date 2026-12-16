import type { Pool, PoolClient } from 'pg'
import { buildTaskOutline } from '../taskOutline'
import type { RegisterTask } from '../assignmentRegister'
import type { Dependency, Project, Task } from '../../types'
import type { TaskMeta } from '../projectWorkspace'
import { isHourlyProject } from '../projectPrecision'
import { waitingForPredecessors } from '../statusScheduling'

type ProjectScope = Pick<Project,'id'|'progress_mode'|'time_granularity'|'status_date'|'project_right'>
type Summary = ProjectScope & {
  task_meta: Record<string,TaskMeta>
}

// A limited member and a filtered register may be missing whole dependency chains.
// Resolve the gate on the server, never include names or IDs of hidden predecessors.
export async function assignmentGates(db:Pool|PoolClient, projects:ProjectScope[], register?:RegisterTask[]) {
  const result = new Map<string,Set<string>>()
  const active = projects.filter(p=>p.progress_mode==='auto' && p.status_date)
  if (!active.length && !register) return result
  const links = active.length ? await db.query<Dependency>(`SELECT project_id,from_task_id,to_task_id,type,lag
    FROM dependencies WHERE project_id=ANY($1::uuid[]) AND active IS DISTINCT FROM false AND type=2`,
  [active.map(p=>p.id)]) : {rows:[]}
  if (!links.rows.length && !register) return result
  const byProject = new Map<string,Dependency[]>()
  for (const link of links.rows) {
    if (!byProject.has(link.project_id)) byProject.set(link.project_id,[])
    byProject.get(link.project_id)!.push(link)
  }
  const relevant = register ? new Set(register.map(t=>t.project_id)) : new Set(byProject.keys())
  const nodes = await db.query<Task>(`SELECT id,project_id,parent_id,end_date,inactive,order_index,'前置任务' AS name
    FROM tasks WHERE project_id=ANY($1::uuid[]) AND NOT is_deleted`,[[...relevant]])
  const tasks = new Map<string,Task[]>()
  for (const t of nodes.rows) {
    if (!tasks.has(t.project_id)) tasks.set(t.project_id,[])
    tasks.get(t.project_id)!.push(t)
  }
  if (register) {
    const positions = new Map<string,string>(), visible=new Set(register.map(t=>t.id))
    for (const project of projects) {
      const all = tasks.get(project.id)??[]
      // Use only the numbered rows visible in a restricted member's Gantt chart.
      const scoped = project.project_right==='limited' ? all.filter(t=>visible.has(t.id)).map(t=>({...t,parent_id:null})) : all
      for (const [id,number] of buildTaskOutline(scoped).numbers) if (visible.has(id)) positions.set(id,number)
    }
    for (const task of register) task.outline=positions.get(task.id)
  }
  for (const p of active) {
    const deps = byProject.get(p.id)
    if (!deps) continue
    const waiting = waitingForPredecessors(tasks.get(p.id)??[],deps,p.status_date,isHourlyProject(p.time_granularity))
    if (waiting.size) result.set(p.id,new Set(waiting.keys()))
  }
  return result
}

export async function annotateAssignmentStatus(db:Pool|PoolClient, projects:Summary[], visible:Set<string>, register?:RegisterTask[]) {
  if (!visible.size) return
  const gates = await assignmentGates(db,projects,register)
  for (const p of projects) {
    for (const task of gates.get(p.id)??[]) if (visible.has(task)) {
      p.task_meta[task] = {...p.task_meta[task],waitingFor:['前置任务']}
    }
  }
}
