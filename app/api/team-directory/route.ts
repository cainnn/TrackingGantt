import { allowed, requireBenefit } from '@/lib/server/benefits'
import type {NextRequest} from 'next/server'
import {teamApi,projectScope,id,amount,body,label,InputError} from '@/lib/server/teamApi'
import {issueInvite,emailAddress,renewTaskInvitation} from '@/lib/server/teamInvites'
import {resolveInvitedTasks,taskBindings} from '@/lib/server/taskInvitations'
import {enrollProjectMember,renewActivation} from '@/lib/server/pendingMembers'
import {RESOURCE_KINDS} from '@/lib/teamWorkspace'
import {conversionSource,convertResource} from '@/lib/server/convertResource'
import {validateAvailability} from '@/lib/workloadCalendar'
import {canViewAllProjects,projectAccessSql} from '@/lib/projectAccessPolicy'
import {grantFor} from '@/lib/projectRights'
import {managesWorkspace,managesProjectPeople,projectMembers} from '@/lib/server/projectMembers'

export function GET(req:NextRequest) {
  return teamApi(req,async(db,user)=>{
    const params=req.nextUrl.searchParams
    const project=params.has('project')?id(params.get('project')):null
    const team=user.teamId
    const manager=managesWorkspace(user)
    const scope=project?await projectScope(db,user,project,false,'scoped'):null
    const manage=scope?managesProjectPeople(user,scope):manager
    const mailReady=manage&&!!(await db.query('SELECT 1 FROM team_mail_settings WHERE team_id=$1',[team])).rowCount
    if(params.has('candidates')) {
      if(!project) throw new InputError('请选择项目')
      if(!manage) throw new InputError('需要项目人员管理权限',403)
      const candidates=await db.query(`SELECT u.id,u.username,u.display_name AS "displayName",u.pending_activation AS pending,tm.role='viewer' AS viewer,tm.role='owner' AS owner FROM team_members tm JOIN users u ON u.id=tm.user_id
        WHERE tm.team_id=$1 AND u.disabled_at IS NULL AND NOT EXISTS (SELECT 1 FROM project_memberships pm WHERE pm.project_id=$2 AND pm.user_id=u.id)
        ORDER BY u.username,u.id`,[team,project])
      return {mailReady,members:candidates.rows.map(({id,username,displayName,viewer,owner,pending})=>({id,username,...(displayName&&{displayName}),...(pending&&{pending:true}),...(viewer&&{viewer:true}),...(owner&&{workspaceOwner:true})}))}
    }
    if(!project&&!manager) throw new InputError('工作区目录仅向工作区管理员开放',403)
    const members=project ? (await projectMembers(db,project,manage))
      .map(({activationCreator,...m})=>({...m,...(m.pending&&manage&&{canActivate:manager||activationCreator===user.userId})})) :
      (await db.query(`SELECT u.id,u.username,u.display_name AS "displayName",u.email,m.role,u.pending_activation AS pending,(u.must_change_password OR u.assigned_initial_password) AS "firstLogin",
      u.role='administrator' AS super,NULL AS access,m.workload_calendar AS calendar,m.workload_revision AS "calendarRevision"
      FROM team_members m JOIN users u ON u.id=m.user_id
      WHERE m.team_id=$1 AND u.disabled_at IS NULL ORDER BY u.username,u.id`,[team])).rows
    const inviteAccess=projectAccessSql(user,3,'manage')
    const invites=manage?(await db.query(`SELECT i.id,i.email,i.account_role,
      CASE WHEN i.activation_user_id IS NULL THEN i.access_mode ELSE pm.access_mode END AS access_mode,
      CASE WHEN i.activation_user_id IS NULL THEN i.project_right ELSE pm.project_right END AS project_right,
      i.project_id,p.name AS project_name,
      i.expires_at,i.sent_at,i.activation_user_id,i.conversion_resource_id,r.name AS conversion_name,
      CASE WHEN i.expires_at<=now() THEN 'expired' ELSE i.status END AS status FROM team_email_invites i LEFT JOIN projects p ON p.id=i.project_id LEFT JOIN team_resources r ON r.id=i.conversion_resource_id AND r.team_id=i.team_id
      LEFT JOIN project_memberships pm ON pm.project_id=i.project_id AND pm.user_id=i.activation_user_id
      WHERE i.team_id=$1 AND i.status='pending' AND ($2::uuid IS NULL OR i.project_id=$2)
        AND (i.project_id IS NULL OR (${inviteAccess.sql})) ORDER BY i.expires_at DESC`,[team,project,...inviteAccess.values])).rows:[]
    const seats=project?null:(await db.query('SELECT * FROM team_seats($1)',[team])).rows[0]
    const resources=project?[]:(await db.query('SELECT id,name,kind,rate::float8,capacity::float8,workdays FROM team_resources WHERE team_id=$1 ORDER BY name,id',[team])).rows
    const budget=allowed(user,'budget')
    return {mailReady,manage,members,invites,seats,resources:budget?resources:resources.filter(r=>r.kind!=='fixed').map(r=>({...r,rate:0}))}
  })
}
export function POST(req:NextRequest) {
  return teamApi(req,async(db,user)=>{
    const data=await body(req), team=user.teamId!
    await db.query('SELECT id FROM teams WHERE id=$1 FOR UPDATE',[team])
    const project=data.project?id(data.project):null
    const scope=project?await projectScope(db,user,project,true):null
    if(scope){
      if(!managesProjectPeople(user,scope)) throw new InputError('需要项目人员管理权限',403)
      if(['seats','resource','calendar'].includes(data.action)) throw new InputError('请在工作区设置中操作')
    } else if(!managesWorkspace(user)) throw new InputError('需要团队管理员权限',403)
    const access=data.access??(project?'limited':'view')
    const grant=grantFor(access)
    if(!grant) throw new InputError('无效项目权限')
    const protectedMember=(member:string)=>user.role!=='administrator' && (scope?.user_id===member||member===user.userId)
    if(data.action==='enroll'||data.action==='activationLink'){
      if(!scope)throw new InputError('请选择要加入的项目')
      return data.action==='enroll'?enrollProjectMember(db,user,scope,data.enrollment):
        renewActivation(db,user,scope,id(data.member))
    }
    if(data.action==='calendar'){
      requireBenefit(user,'personalCalendar')
      if(!Number.isSafeInteger(data.revision)||data.revision<0)throw new InputError('请先刷新成员日历')
      let calendar
      try{calendar=validateAvailability(data.calendar)}catch(e){throw new InputError((e as Error).message)}
      const saved=await db.query(`UPDATE team_members SET workload_calendar=$3,workload_revision=workload_revision+1
        WHERE team_id=$1 AND user_id=$2 AND workload_revision=$4
        RETURNING workload_calendar AS calendar, workload_revision AS "calendarRevision"`,
        [team,id(data.member),calendar,data.revision])
      if(!saved.rowCount)throw new InputError('成员或工作日历已变更，请刷新后重试',409)
      return saved.rows[0]
    }
    if(data.action==='seats'){
      if(user.role!=='administrator') throw new InputError('仅超级管理员可配置席位',403)
      const license=(await db.query('SELECT plan FROM team_subscriptions WHERE team_id=$1',[team])).rows[0]
      if(!['legacy','trial'].includes(license?.plan))throw new InputError('已开通套餐，请在会员与订阅中调整席位',409)
      const limit=data.limit
      if(limit!==null && (!Number.isSafeInteger(limit)||limit<1||limit>1000000)) throw new InputError('席位数无效')
      const count=(await db.query('SELECT active+reserved AS used FROM team_seats($1)',[team])).rows[0]
      if(limit!==null && limit<count.used) throw new InputError('席位数小于已使用及预留席位',409)
      await db.query('UPDATE teams SET seat_limit=$2 WHERE id=$1',[team,limit]);return true
    }
    if(data.action==='resource'){
      const {kind,workdays}=data
      if(kind==='fixed'||data.rate!==0)requireBenefit(user,'budget')
      if(data.resource && !allowed(user,'budget') && (await db.query("SELECT 1 FROM team_resources WHERE id=$1 AND team_id=$2 AND (rate<>0 OR kind='fixed')",[id(data.resource),team])).rowCount)requireBenefit(user,'budget')
      if(typeof kind!=='string'||!Object.hasOwn(RESOURCE_KINDS,kind)||!Array.isArray(workdays)||!workdays.length||workdays.length>7||workdays.some(d=>!Number.isInteger(d)||d<0||d>6)||new Set(workdays).size!==workdays.length) throw new InputError('资源类型或工作日无效')
      const values=[team,label(data.name,100),kind,amount(data.rate),amount(data.capacity,24),workdays]
      if(data.resource){
        const result=await db.query('UPDATE team_resources SET name=$2,kind=$3,rate=$4,capacity=$5,workdays=$6 WHERE team_id=$1 AND id=$7 RETURNING id',[...values,id(data.resource)])
        if(!result.rowCount) throw new InputError('资源不存在',404)
      }else await db.query('INSERT INTO team_resources(team_id,name,kind,rate,capacity,workdays,creator_id) VALUES($1,$2,$3,$4,$5,$6,$7)',[...values,user.userId])
      return true
    }
    if(data.action==='removeFromProject'){
      if(!project) throw new InputError('请选择项目')
      const member=id(data.member)
      if(protectedMember(member)) throw new InputError('不能移除自己或项目所有者',403)
      const result=await db.query(`DELETE FROM project_memberships pm USING users u WHERE pm.user_id=u.id AND pm.project_id=$1
        AND pm.user_id=$2 AND pm.user_id<>$3 AND u.role<>'administrator'`,[project,member,user.userId])
      if(!result.rowCount)throw new InputError('无法移除此项目成员',409)
      return true
    }
    if(data.action==='grant'){
      if(!project||!Array.isArray(data.members)||!data.members.length||data.members.length>500) throw new InputError('请选择项目和成员')
      const ids=[...new Set<string>(data.members.map(id))]
      // Owners see all projects, but still need to join the roster explicitly
      // before anyone can assign tasks to them.
      if(ids.some(member=>protectedMember(member) && !(member===user.userId && canViewAllProjects(user)))) {
        throw new InputError('不能变更自己或项目所有者的权限',403)
      }
      if (data.projectManager !== undefined && typeof data.projectManager !== 'boolean') throw new InputError('项目经理设置无效')
      if (data.projectManager && access !== 'edit') throw new InputError('项目经理需要项目编辑权限')
      if(grant.right!=='limited'&&(await db.query(`SELECT 1 FROM team_members m JOIN users u ON u.id=m.user_id
        WHERE m.team_id=$1 AND m.user_id=ANY($2::uuid[]) AND (u.must_change_password OR u.assigned_initial_password) LIMIT 1`,[team,ids])).rowCount)
        throw new InputError('使用初始密码的成员仅可授予受限成员权限',409)
      const result=await db.query(`INSERT INTO project_memberships(project_id,user_id,access_mode,project_right)
        SELECT $2,m.user_id,$4,$5 FROM team_members m JOIN users u ON u.id=m.user_id WHERE m.team_id=$1 AND m.user_id=ANY($3::uuid[])
          AND u.disabled_at IS NULL AND (u.role<>'administrator' OR m.role='owner') AND (m.role<>'viewer' OR ($4='view' AND $5::text IS NULL))
        ON CONFLICT(project_id,user_id) DO UPDATE SET access_mode=excluded.access_mode,project_right=excluded.project_right`,[team,project,ids,grant.mode,grant.right])
      if(result.rowCount!==ids.length) throw new InputError('请选择本团队的成员')
      if (data.projectManager) {
        const granted = await db.query(`INSERT INTO project_status_managers(project_id,user_id,assigned_by)
          SELECT $2,user_id,$4 FROM team_members WHERE team_id=$1 AND user_id=ANY($3::uuid[]) AND role<>'viewer'
          ON CONFLICT(project_id,user_id) DO UPDATE SET assigned_by=excluded.assigned_by, assigned_at=NOW()`,
        [team,project,ids,user.userId])
        if (granted.rowCount !== ids.length) throw new InputError('只读成员不能设为项目经理')
      } else if (access !== 'edit' || data.projectManager === false) {
        await db.query('DELETE FROM project_status_managers WHERE project_id=$1 AND user_id=ANY($2::uuid[])',[project,ids])
      }
      return true
    }
    let emails:string[],role=data.role??'member',mode=grant,target=project,source:string|null=null
    if(data.action==='convert'){
      requireBenefit(user,'conversion')
      if(!project) throw new InputError('请在项目人员中转换虚拟资源')
      source=id(data.resource)
      const resource=await conversionSource(db,project,source)
      if(resource.resource_revision!==data.resourceRevision) throw new InputError('资源分配已变化，请刷新后再转换',409)
      if(data.member){
        const member=id(data.member)
        if(data.emails) throw new InputError('请选择一位成员或填写一个邮箱')
        const active=await db.query(`SELECT tm.role,(u.must_change_password OR u.assigned_initial_password) AS initial_password FROM team_members tm JOIN users u ON u.id=tm.user_id
          WHERE tm.team_id=$1 AND tm.user_id=$2 AND u.disabled_at IS NULL`,[team,member])
        if(!active.rowCount) throw new InputError('请选择当前工作区的已激活成员',409)
        if(active.rows[0].initial_password&&mode.right!=='limited')throw new InputError('使用初始密码的成员仅可授予受限成员权限',409)
        await db.query(`INSERT INTO project_memberships(project_id,user_id,access_mode,project_right)
          VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[project,member,active.rows[0].role==='viewer'?'view':mode.mode,active.rows[0].role==='viewer'?null:mode.right])
        return convertResource(db,project,source,member)
      }
    }
    if(data.action==='revoke'||data.action==='renew'){
      const invite=(await db.query("SELECT * FROM team_email_invites WHERE id=$1 AND team_id=$2 AND status='pending' FOR UPDATE",[id(data.invite),team])).rows[0]
      if(!invite || (project && project!==invite.project_id)) throw new InputError('邀请不存在或已接受',404)
      if(invite.handoff_source_id)throw new InputError('请在超级管理中心的「账号迁移」中管理交接邀请',409)
      if(invite.project_id && !project && !managesProjectPeople(user,await projectScope(db,user,invite.project_id,true))) throw new InputError('需要项目人员管理权限',403)
      const bindings=await taskBindings(db,invite)
      if(data.action==='revoke'){
        await db.query("UPDATE team_email_invites SET status='revoked' WHERE id=$1",[invite.id])
        if(bindings.length)await resolveInvitedTasks(db,invite.project_id,invite.id,bindings)
        return true
      }
      if(bindings.length){
        const link=await renewTaskInvitation(db,invite)
        const origin=(await db.query('SELECT public_url FROM team_mail_settings WHERE team_id=$1',[team])).rows[0]?.public_url
        return {links:[origin?{...link,origin}:link]}
      }
      if(invite.activation_user_id){
        const targetProject=scope??await projectScope(db,user,invite.project_id,true)
        return renewActivation(db,user,targetProject,invite.activation_user_id)
      }
      emails=[invite.email];role=invite.project_id?'member':invite.account_role
      mode={mode:invite.access_mode,right:invite.project_right}
      target=invite.project_id;source=invite.conversion_resource_id
      if(source)requireBenefit(user,'conversion')
      if(source && target) await conversionSource(db,target,source)
    } else if(data.action==='invite'||data.action==='convert'){
      emails=[...new Set(label(data.emails,15000).toLowerCase().split(/[\s,;，；]+/).filter(Boolean))]
      if(source && emails.length!==1) throw new InputError('每次转换仅能指定一个邀请邮箱')
      if(!emails.length||emails.length>50||emails.some(e=>!emailAddress(e))||!['manager','member'].includes(role)) throw new InputError('请输入有效邮箱，每次最多 50 个，并选择账户角色')
    } else throw new InputError('未知操作')
    if(target && role!=='member') throw new InputError('项目邀请仅授予项目权限，请在工作区设置中管理账户角色')
    const links:Awaited<ReturnType<typeof issueInvite>>[]=[]
    for(const email of emails){
      if(!target && (await db.query('SELECT 1 FROM users u JOIN team_members m ON m.user_id=u.id WHERE m.team_id=$1 AND lower(trim(u.email))=$2',[team,email])).rowCount) throw new InputError(email+' 已加入团队',409)
      links.push(await issueInvite(db,team,target,email,role,mode,user.userId,source))
    }
    // A manager may be working over localhost while invitees use the public site.
    const origin=(await db.query('SELECT public_url FROM team_mail_settings WHERE team_id=$1',[team])).rows[0]?.public_url
    return {links:origin ? links.map(link=>({...link,origin})) : links}
  })
}
