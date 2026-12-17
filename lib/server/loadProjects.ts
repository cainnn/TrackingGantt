import type {PoolClient} from 'pg'
import type {JwtPayload} from '../auth'
import type {LoadProject} from '../resourceWorkload'
import {canSeeBudget,type ProjectGrant} from '../projectRights'
import {virtualAllocations} from './virtualAllocations'

// The caller has already resolved project access in this read-only transaction.
// Only join people from these projects, never the entire team directory.
export async function attachLoadData(db:PoolClient,user:JwtPayload,projects:(LoadProject&ProjectGrant)[]) {
  const byId=new Map(projects.map(p=>[p.id,p]))
  const full=projects.filter(p=>p.project_right!=='limited').map(p=>p.id)
  const members=await db.query(`SELECT m.project_id, u.id, u.username, u.display_name AS "displayName", tm.workload_calendar AS calendar
      FROM project_memberships m JOIN projects p ON p.id=m.project_id
      JOIN users u ON u.id=m.user_id
      LEFT JOIN team_members tm ON tm.team_id=p.team_id AND tm.user_id=u.id
      WHERE p.team_id=$1 AND m.project_id=ANY($2::uuid[]) AND (m.project_id=ANY($3::uuid[]) OR u.id=$4)
        AND (tm.user_id IS NOT NULL OR u.role='administrator') ORDER BY u.username,u.id`,
    [user.teamId,projects.map(p=>p.id),full,user.userId])
  for(const p of projects){
    p.members=[]
    if(p.project_right==='limited'){
      p.resources=[]
      for(const entry of Object.values(p.task_meta??{})){
        entry.people=entry.people?.filter(person=>person.userId===user.userId)
      }
    }
  }
  for(const {project_id,...member} of members.rows)byId.get(project_id)?.members?.push(member)
  const allocations=await virtualAllocations(db,full)
  return allocations.flatMap(a=>canSeeBudget(byId.get(a.project_id)?.project_right)?[a]:
    a.kind==='labor'?[{...a,rate:0}]:[])
}
