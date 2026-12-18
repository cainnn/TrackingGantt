import { randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'
import type { PoolClient } from 'pg'
import type { JwtPayload } from '../auth'
import { validViewerUsername, type ProjectViewer, type ViewerReceipt } from '../projectViewer'
import { managesProjectPeople } from './projectMembers'
import { id, InputError, projectScope } from './teamApi'

type StoredViewer = ProjectViewer & {id:string}

async function authorize(db:PoolClient, actor:JwtPayload, project:string, write:boolean) {
  if(!actor.teamId || actor.viewProjectId || actor.shareProjectId || actor.role==='view')
    throw new InputError('需要项目人员管理权限',403)
  const scope=await projectScope(db,actor,project,write)
  if(!managesProjectPeople(actor,scope))throw new InputError('需要项目人员管理权限',403)
}

async function storedViewer(db:PoolClient, project:string, write=false):Promise<StoredViewer|undefined>{
  return (await db.query<StoredViewer>(`SELECT u.id,u.username,u.session_version AS revision,
    u.disabled_at IS NOT NULL AS disabled,
    (SELECT max(l.created_at)::date::text FROM login_logs l WHERE l.user_id=u.id) AS "lastLogin"
    FROM users u WHERE u.view_project_id=$1 ${write?'FOR UPDATE OF u':''}`,[project])).rows[0]
}

function summary(viewer:StoredViewer):ProjectViewer{
  const {username,revision,disabled,lastLogin}=viewer
  return {username,revision,disabled,lastLogin}
}

export async function projectViewer(db:PoolClient,actor:JwtPayload,project:string){
  await authorize(db,actor,id(project),false)
  const row=await storedViewer(db,project)
  return row?summary(row):null
}

// The caller holds a transaction. Issued passwords exist only in the one-time
// HTTPS response. The audit table contains the actor and action, never credentials.
export async function manageProjectViewer(db:PoolClient,actor:JwtPayload,data:Record<string,unknown>):Promise<ViewerReceipt>{
  const project=id(data.project)
  const action=data.action
  if(action!=='create'&&action!=='disable'&&action!=='enable'&&action!=='reset')
    throw new InputError('请选择创建、停用、重新启用或重置密码')
  await authorize(db,actor,project,true)
  const current=await storedViewer(db,project,true)
  if(action==='create'){
    if(current)throw new InputError('该项目已设置查看账号，请刷新',409)
    const username=typeof data.username==='string'?data.username.trim():''
    if(!validViewerUsername(username))throw new InputError('登录名需为 2 至 50 个字符，可用汉字、字母、数字和 . _ -，不能使用系统保留名')
    // A view login must not be confused with an existing person or resource.
    const conflicts=await db.query(`SELECT 1 FROM users u WHERE lower(u.username)=lower($1) OR lower(trim(u.email))=lower($1)
      UNION ALL SELECT 1 FROM users u JOIN team_members tm ON tm.user_id=u.id
        WHERE tm.team_id=$2 AND lower(trim(u.display_name))=lower($1)
      UNION ALL SELECT 1 FROM tasks t JOIN projects p ON p.id=t.project_id
        WHERE p.team_id=$2 AND NOT t.is_deleted AND lower(trim(t.assignee))=lower($1)
      UNION ALL SELECT 1 FROM project_workspace w JOIN projects p ON p.id=w.project_id
        CROSS JOIN LATERAL jsonb_array_elements(w.resources) r
        WHERE p.team_id=$2 AND lower(trim(r->>'name'))=lower($1)
      UNION ALL SELECT 1 FROM team_resources r WHERE r.team_id=$2 AND lower(trim(r.name))=lower($1) LIMIT 1`,
      [username,actor.teamId])
    if(conflicts.rowCount)throw new InputError('登录名已使用或与现有负责人重名，请换一个名称',409)
    const password=randomBytes(18).toString('base64url')
    const created=await db.query(`INSERT INTO users(username,role,view_project_id,password_hash)
      VALUES($1,'view',$2,$3) ON CONFLICT DO NOTHING RETURNING id`,[username,project,await bcrypt.hash(password,10)])
    if(!created.rowCount)throw new InputError('登录名或项目账号已被使用，请刷新后重试',409)
    return finish(created.rows[0].id,password)
  }
  if(!current||current.revision!==data.revision)throw new InputError('账号已变化，请刷新后重试',409)
  if(current.disabled!==(action==='enable'))throw new InputError('账号状态已变化，请刷新',409)
  const password=action==='disable'?undefined:randomBytes(18).toString('base64url')
  const hash=password?await bcrypt.hash(password,10):null
  await db.query(`UPDATE users SET disabled_at=CASE WHEN $2::text IS NULL THEN now() ELSE NULL END,
    password_hash=COALESCE($2,password_hash),session_version=session_version+1,updated_at=now()
    WHERE id=$1 AND view_project_id=$3`,[current.id,hash,project])
  return finish(current.id,password)

  async function finish(viewer:string,password?:string){
    await db.query(`INSERT INTO project_view_login_events(project_id,viewer_id,actor_id,action)
      VALUES($1,$2,$3,$4)`,[project,viewer,actor.userId,action])
    const row=await storedViewer(db,project)
    if(!row||row.id!==viewer)throw new InputError('账号变更未完成，请刷新后重试',409)
    return {viewer:summary(row),...(password&&{password})}
  }
}
