import {createHash} from 'node:crypto'
import bcrypt from 'bcryptjs'
import type {PoolClient} from 'pg'
import type {JwtPayload} from '../auth'
import type {RegistrationPreview,RegistrationReceipt} from '../assignedRegistration'
import type {TaskMeta,Resource} from '../projectWorkspace'
import {validMemberHours} from '../projectEnrollment'
import {registrationGroups,matchRegistrations,type Candidate} from './assignmentNames'
import {managesProjectPeople} from './projectMembers'
import {InputError,projectScope,id} from './teamApi'

const changed=()=>new InputError('任务、账号或项目权限已变化，请刷新预览后重试',409)

async function scan(db:PoolClient,user:JwtPayload,projectId:string,write:boolean){
  const project=id(projectId),team=user.teamId
  if(!team||user.shareProjectId||user.role==='view')throw new InputError('需要项目人员管理权限',403)
  if(write)await db.query('SELECT id FROM teams WHERE id=$1 FOR UPDATE',[team])
  const scope=await projectScope(db,user,project,write)
  if(!managesProjectPeople(user,scope))throw new InputError('需要项目人员管理权限',403)
  const workspace=(await db.query<{revision:number;task_meta:Record<string,TaskMeta>;resources:Resource[]}>(
    'SELECT revision,task_meta,resources FROM project_workspace WHERE project_id=$1'+(write?' FOR UPDATE':''),[project])).rows[0]
  // A saved people array (including []) means an explicit allocation decision.
  // Never reconstruct a cleared grant from a leftover imported name.
  const tasks=await db.query<{id:string;name:string}>(`WITH RECURSIVE excluded(id) AS (
      SELECT id FROM tasks WHERE project_id=$1 AND (inactive OR is_deleted)
      UNION SELECT t.id FROM tasks t JOIN excluded parent ON parent.id=t.parent_id WHERE t.project_id=$1
    )
    SELECT t.id,trim(t.assignee) AS name FROM tasks t
    LEFT JOIN project_workspace w ON w.project_id=t.project_id
    WHERE t.project_id=$1 AND NOT EXISTS (SELECT 1 FROM excluded WHERE id=t.id)
      AND nullif(trim(t.assignee),'') IS NOT NULL AND w.task_meta->t.id::text->'people' IS NULL
      AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id=t.id AND NOT c.is_deleted)
      AND NOT EXISTS (SELECT 1 FROM virtual_assignments a WHERE a.task_id=t.id AND a.project_id=t.project_id)
    ORDER BY t.order_index,t.id ${write?'FOR SHARE OF t':''}`,[project])
  const groups=registrationGroups(tasks.rows)
  const labels=[...new Set(groups.flatMap(g=>g.username?[g.name.toLowerCase(),g.username.toLowerCase()]:[]))]
  const accounts=await db.query<Candidate>(`SELECT u.id,u.username,u.display_name AS "displayName",u.role,
    u.pending_activation AS pending,u.disabled_at IS NOT NULL AS disabled,m.role AS "teamRole",
    pm.access_mode AS access,pm.project_right AS right
    FROM users u JOIN team_members m ON m.user_id=u.id AND m.team_id=$1
    LEFT JOIN project_memberships pm ON pm.user_id=u.id AND pm.project_id=$2
    WHERE lower(trim(u.username))=ANY($3::text[]) OR lower(trim(u.display_name))=ANY($3::text[])
    ORDER BY u.id ${write?'FOR UPDATE OF u,m':''}`,[team,project,labels])
  // Other teams' identities are never returned, linked or changed.
  const reserved=await db.query<{name:string}>(`SELECT trim(u.username) AS name FROM users u
    WHERE lower(trim(u.username))=ANY($2::text[]) AND NOT EXISTS(
      SELECT 1 FROM team_members m WHERE m.user_id=u.id AND m.team_id=$1)
    UNION SELECT trim(u.email) FROM users u WHERE lower(trim(u.email))=ANY($2::text[])
    UNION SELECT trim(r.name) FROM team_resources r WHERE r.team_id=$1 AND lower(trim(r.name))=ANY($2::text[])`,[team,labels])
  const plans=matchRegistrations(groups,accounts.rows,
    [...reserved.rows.map(r=>r.name),...(workspace?.resources??[]).map(r=>r.name.trim())])
  const seats=(await db.query('SELECT active,reserved,seat_limit FROM team_seats($1)',[team])).rows[0]
  const availableSeats=seats.seat_limit==null?null:Math.max(0,seats.seat_limit-seats.active-seats.reserved)
  const proof=createHash('sha256').update(JSON.stringify({
    team,actor:user.userId,scope,revision:workspace?.revision,plans,availableSeats,
  })).digest('hex')
  const preview:RegistrationPreview={project,proof,availableSeats,rows:plans.map(p=>p.row)}
  return {team,project,workspace,plans,preview}
}

export async function previewRegistration(db:PoolClient,user:JwtPayload,project:string){
  return (await scan(db,user,project,false)).preview
}

export async function applyRegistration(db:PoolClient,user:JwtPayload,projectId:string,proof:unknown,selection:unknown):Promise<RegistrationReceipt>{
  if(!Array.isArray(selection)||!selection.length||selection.some(k=>typeof k!=='string'||!k.trim())||
    new Set(selection).size!==selection.length)throw new InputError('请选择需要注册或关联的人员')
  const {team,project,workspace,plans,preview}=await scan(db,user,projectId,true)
  if(proof!==preview.proof)throw changed()
  const requested=new Set<string>(selection)
  const selected=plans.filter(p=>requested.has(p.row.name))
  if(selected.length!==requested.size||selected.some(p=>p.row.action==='skip'||!p.row.username))
    throw new InputError('只能关联预览中可选择的个人姓名',409)
  const created=selected.filter(p=>p.row.action==='create').length
  if(preview.availableSeats!==null&&preview.availableSeats<created)
    throw new InputError('团队可用席位不足，请调整选择或释放席位',409)
  // Keep the deployment's bootstrap policy out of client bundles, receipts and logs.
  const suffix=process.env.ASSIGNED_PASSWORD_SUFFIX
  if(created&&(!suffix?.trim()||Buffer.byteLength(suffix)>22))
    throw new InputError('请先在服务器配置有效的成员初始密码后缀',503)
  const changes:Record<string,TaskMeta>={}
  const audit:{userId:string;name:string;created:boolean;joined:boolean;tasks:string[]}[]=[]
  for(const {row,account,ids} of selected){
    const username=row.username!
    let userId=account?.id
    if(!userId){
      const hash=await bcrypt.hash(username+suffix,10)
      const inserted=await db.query(`INSERT INTO users(username,display_name,password_hash,role,assigned_initial_password)
        VALUES($1,$2,$3,'admin',true) RETURNING id`,[username,row.name,hash])
      userId=inserted.rows[0].id as string
      await db.query("INSERT INTO team_members(team_id,user_id,role) VALUES($1,$2,'member')",[team,userId])
    }
    if(!row.inProject){
      // Grant exactly this project, without replacing any existing rights.
      await db.query(`INSERT INTO project_memberships(project_id,user_id,access_mode,project_right)
        VALUES($1,$2,'view','limited')`,[project,userId])
    }
    for(const task of ids){
      const before=workspace?.task_meta[task]??{}
      const hours=before.effortHours??0
      if(!validMemberHours(hours))throw new InputError('请先核对「'+row.name+'」的任务工时',409)
      const displayName=account?.displayName||row.name
      changes[task]={...before,people:[{userId,username,hours,
        ...(displayName!==username&&{displayName}),...(before.effortHours==null&&{unestimated:true})}]}
    }
    audit.push({userId,name:row.name,created:!account,joined:!row.inProject,tasks:ids})
  }
  if(!workspace){
    await db.query('INSERT INTO project_workspace(project_id,task_meta,revision) VALUES($1,$2::jsonb,1)',
      [project,JSON.stringify(changes)])
  }else{
    const result=await db.query(`UPDATE project_workspace SET revision=revision+1,updated_at=now(),
      task_meta=task_meta || $2::jsonb WHERE project_id=$1 AND revision=$3`,
      [project,JSON.stringify(changes),workspace.revision])
    if(!result.rowCount)throw changed()
  }
  await db.query(`INSERT INTO project_assignment_registrations(project_id,actor_id,changes)
    VALUES($1,$2,$3::jsonb)`,[project,user.userId,JSON.stringify(audit)])
  return {created,reused:selected.length-created,joined:audit.filter(a=>a.joined).length,
    linked:Object.keys(changes).length,rows:selected.map(p=>p.row)}
}
