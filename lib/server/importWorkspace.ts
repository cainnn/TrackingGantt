import type { PoolClient } from 'pg'
import type { JwtPayload } from '../auth'
import type { ImportDetails, ImportDirectory, ResourceTarget } from '../importPlan'
import { validateTaskMeta, type TaskMeta } from '../projectWorkspace'
import { canViewAllProjects } from '../projectAccessPolicy'
import { canSeeBudget } from '../projectRights'
import { projectMembers } from './projectMembers'
import { id, InputError, label } from './teamApi'

export async function importDirectory(db: PoolClient, user: JwtPayload, project?: string): Promise<ImportDirectory> {
  if (!user.teamId || user.shareProjectId) throw new InputError('当前会话无法导入资源',403)
  if (!project && user.role !== 'administrator') throw new InputError('仅超级管理员可导入新项目',403)
  const roster = project ? await projectMembers(db, project) : null
  if (roster && !canViewAllProjects(user) && !roster.some(m=>m.id===user.userId && m.access==='edit')) {
    throw new InputError('需要项目编辑权限才能导入',403)
  }
  const members = roster ?? (await db.query<{id:string;username:string}>(`SELECT u.id,u.username FROM users u
        JOIN team_members tm ON tm.user_id=u.id WHERE tm.team_id=$1 AND u.disabled_at IS NULL ORDER BY u.username,u.id`,[user.teamId])).rows
  const resources = await db.query(`SELECT r.id,r.name,COALESCE(x.kind,r.kind) AS kind,x.resource_id IS NOT NULL AS linked
    FROM team_resources r LEFT JOIN project_resources x ON x.resource_id=r.id AND x.project_id=$2
    WHERE r.team_id=$1 ORDER BY linked DESC,r.name,r.id`,[user.teamId,project ?? null])
  return {teamId:user.teamId, members:members.map(({id,username})=>({id,username})), resources:resources.rows}
}

type Incoming = { id:string; imported?:ImportDetails }
function target(value: ResourceTarget): ResourceTarget {
  if (value?.kind==='member' || value?.kind==='resource') return {kind:value.kind,id:id(value.id)}
  if (value?.kind==='new') return {kind:'new',name:label(value.name,100)}
  throw new InputError('无效的资源分配')
}

// The caller owns the transaction and has already checked write access and assigned task UUIDs.
export async function applyImportedDetails(db:PoolClient, project:string, user:JwtPayload, rows:Incoming[], creating=false) {
  const mapped = rows.filter(t => t.imported !== undefined)
  if (!mapped.length) return
  if (user.shareProjectId || !user.teamId) throw new InputError('当前会话无法导入资源',403)
  const ids = mapped.map(t=>id(t.id))
  const owned = await db.query('SELECT id FROM tasks WHERE project_id=$1 AND NOT is_deleted AND id=ANY($2::uuid[])',[project,ids])
  if (owned.rowCount!==ids.length) throw new InputError('导入任务不属于此项目或已经删除',409)
  const entries = mapped.map(({id,imported})=>{
    if (!imported || typeof imported!=='object' || Array.isArray(imported)) throw new InputError('导入的分配信息无效')
    const assignments = imported.assignments
    if (assignments!==undefined && (!Array.isArray(assignments) || assignments.length>100)) throw new InputError('每项任务最多分配 100 个资源')
    let meta:TaskMeta = {}
    try { if (imported.meta!==undefined) meta=validateTaskMeta(imported.meta) }
    catch (e) { throw new InputError((e as Error).message) }
    return {id,meta,assignments:assignments?.map(target)}
  })
  const permission=!creating&&!canViewAllProjects(user)?(await db.query(
    'SELECT project_right FROM project_memberships WHERE project_id=$1 AND user_id=$2',[project,user.userId])).rows[0]:null
  const costs=canSeeBudget(permission?.project_right)
  if(!costs&&entries.some(e=>Object.hasOwn(e.meta,'budgetCents')||e.assignments?.some(a=>a.kind!=='member'))) {
    throw new InputError('导入成本与虚拟资源需要项目管理员权限',403)
  }
  const directory = await importDirectory(db,user, creating ? undefined : project)
  const members = new Map(directory.members.map(m=>[m.id,m.username]))
  const existing = new Map(directory.resources.map(r=>[r.id,r]))
  const newNames = new Map<string,string>(), users = new Set<string>(), resources = new Set<string>()
  for (const row of entries) for (const a of row.assignments ?? []) {
    if (a.kind==='member') {
      if (!members.has(a.id)) throw new InputError('成员不在当前团队或项目中，请重新匹配',409)
      users.add(a.id)
    } else if (a.kind==='resource') {
      if (!existing.has(a.id)) throw new InputError('虚拟资源不在当前团队中，请重新匹配',409)
      resources.add(a.id)
    } else newNames.set(a.name.toLowerCase(),a.name)
  }
  if (users.size+resources.size+newNames.size>500) throw new InputError('一次最多导入 500 个不同资源')
  if (creating && users.size) {
    // Only explicit matches to existing accounts grant access. Never invite or email a name from a file.
    await db.query(`INSERT INTO project_memberships(project_id,user_id,access_mode)
      SELECT $1,user_id,'view' FROM team_members WHERE team_id=$2 AND user_id=ANY($3::uuid[])
      ON CONFLICT DO NOTHING`,[project,user.teamId,[...users]])
    const joined = await projectMembers(db,project)
    if (joined.filter(m=>users.has(m.id)).length!==users.size) throw new InputError('成员列表已变更，请重新匹配',409)
  }
  const created = new Map<string,string>()
  if (newNames.size) {
    // Serialise name checks for parallel imports to the same team, without locking other workspaces.
    await db.query('SELECT id FROM teams WHERE id=$1 FOR UPDATE',[user.teamId])
    const found = await db.query(`SELECT r.id,r.name,r.creator_id,x.kind FROM team_resources r
      LEFT JOIN project_resources x ON x.resource_id=r.id AND x.project_id=$3
      WHERE r.team_id=$1 AND lower(r.name)=ANY($2::text[])`,[user.teamId,[...newNames.keys()],project])
    // An existing-project save may be retried after a lost response. Reuse only an
    // unambiguous labour resource that this user already linked to this project.
    for (const r of found.rows) {
      const key=r.name.toLowerCase()
      if (creating || r.creator_id!==user.userId || r.kind!=='labor' || !newNames.has(key))
        throw new InputError('同名虚拟资源已存在，请匹配现有资源',409)
      newNames.delete(key)
      created.set(key,r.id)
      resources.add(r.id)
    }
    const added = await db.query(`INSERT INTO team_resources(team_id,creator_id,name,kind,rate,capacity)
      SELECT $1,$2,name,'labor',0,8 FROM unnest($3::text[]) AS n(name) RETURNING id,name`,[user.teamId,user.userId,[...newNames.values()]])
    for (const r of added.rows) { created.set(r.name.toLowerCase(),r.id); resources.add(r.id) }
  }
  if (resources.size) {
    await db.query(`INSERT INTO project_resources(project_id,resource_id,kind,rate,capacity)
      SELECT $1,id,kind,rate,capacity FROM team_resources WHERE team_id=$2 AND id=ANY($3::uuid[])
      ON CONFLICT DO NOTHING`,[project,user.teamId,[...resources]])
  }
  const previous = await db.query('SELECT task_meta FROM project_workspace WHERE project_id=$1 FOR UPDATE',[project])
  const taskMeta: Record<string,TaskMeta> = previous.rows[0]?.task_meta ?? {}
  const changes: Record<string,TaskMeta> = {}
  const reassigned:string[] = [], allocations:{task:string; resource:string; quantity:number}[] = []
  for (const row of entries) {
    const meta:TaskMeta = {...taskMeta[row.id],...row.meta}
    if (row.assignments) {
      if(costs)reassigned.push(row.id)
      delete meta.pendingAssignee
      meta.people=[]
      const people = new Set<string>(), virtual = new Set<string>()
      for (const a of row.assignments) {
        if (a.kind==='member') people.add(a.id)
        else virtual.add(a.kind==='new' ? created.get(a.name.toLowerCase())! : a.id)
      }
      // Allocate estimated hours across labour resources once, retaining the total to the centihour.
      const count = people.size + [...virtual].filter(key=>!existing.has(key) || existing.get(key)?.kind==='labor').length
      const cents = Math.round((meta.effortHours ?? 0)*100)
      let ordinal=0
      const portion = () => (Math.floor(cents/count)+(ordinal++ < cents%count ? 1 : 0))/100
      for (const userId of people) {
        const prior=taskMeta[row.id]?.people?.find(p=>p.userId===userId)?.convertedCostCents
        meta.people.push({userId,username:members.get(userId)!,hours:portion(),...(prior!==undefined&&{convertedCostCents:prior})})
      }
      for (const key of virtual) allocations.push({task:row.id,resource:key,
        quantity:existing.has(key) && existing.get(key)?.kind!=='labor' ? 0 : portion()})
    }
    changes[row.id]=meta
  }
  if (reassigned.length) {
    await db.query('DELETE FROM virtual_assignments WHERE project_id=$1 AND task_id=ANY($2::uuid[])',[project,reassigned])
    if (allocations.length) await db.query(`INSERT INTO virtual_assignments(project_id,task_id,resource_id,quantity)
      SELECT $1,a.task,a.resource,a.quantity FROM jsonb_to_recordset($2::jsonb) AS a(task uuid,resource uuid,quantity numeric)`,
      [project,JSON.stringify(allocations)])
    await db.query('UPDATE projects SET resource_revision=resource_revision+1 WHERE id=$1',[project])
  }
  await db.query(`INSERT INTO project_workspace(project_id,revision,task_meta) VALUES($1,1,$2::jsonb)
    ON CONFLICT(project_id) DO UPDATE SET task_meta=project_workspace.task_meta || EXCLUDED.task_meta,
      revision=project_workspace.revision+1,updated_at=NOW()`,[project,JSON.stringify(changes)])
}
