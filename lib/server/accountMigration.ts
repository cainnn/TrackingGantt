import {createHash} from 'node:crypto'
import type {PoolClient} from 'pg'
import type {JwtPayload} from '../auth'
import type {TaskMeta} from '../projectWorkspace'
import type {EnrollmentResult} from '../projectEnrollment'
import {PROJECT_RIGHTS} from '../projectRights'
import {migrationLabels,policyLabels,memberAfterMerge,transferAllocation,
  type Membership,type MigrationEffect,type MigrationPreview,type Profile,type TransferRequest} from '../accountMigration'
import {loadInventory,publicIdentity,type Inventory} from './accountInventory'
import {auditMigration,assertSingleProject,changeOwner,disableAccount,grantMembership,retireFromProject} from './accountHandoff'
import {reservedUsername} from './accountScope'
import {enrollProjectMember,renewActivation} from './pendingMembers'
import {emailAddress,inviteDigest} from './teamInvites'
import {id,InputError,label} from './teamApi'

type Item=Inventory['inventories'][number]
const conflict=(message:string)=>new InputError(message,409)
function rightName(grant:Membership|null) {
  if(!grant)return '未加入'
  if(grant.manager)return '项目经理'
  return grant.right?PROJECT_RIGHTS[grant.right].label:grant.mode==='edit'?'可编辑':'只读'
}
function profileFields(input:unknown):Profile {
  if(!input||typeof input!=='object')throw new InputError('请填写个人账号信息')
  const fields=input as Profile
  const username=label(fields.username,50),email=label(fields.email,254).toLowerCase()
  const displayName=fields.displayName==null||fields.displayName===''?null:label(fields.displayName,80)
  if(reservedUsername(username)||/[\u0000-\u001f\u007f@]/u.test(username))throw new InputError('用户名不能包含控制字符、@ 或系统保留名')
  if(displayName&&/[\u0000-\u001f\u007f]/u.test(displayName))throw new InputError('姓名不能包含控制字符')
  if(!emailAddress(email))throw new InputError('请输入有效的个人邮箱')
  return {username,email,displayName}
}

export function readMigration(data:TransferRequest) {
  if(!data || typeof data.operation!=='string'||!Object.hasOwn(migrationLabels,data.operation))throw new InputError('请选择迁移操作')
  const {operation}=data
  const request:TransferRequest={operation,source:id(data.source)}
  if(['handoff','tasks','merge'].includes(operation))request.target=id(data.target)
  if(['handoff','invite','tasks','cancel'].includes(operation))request.project=id(data.project)
  if(['handoff','invite'].includes(operation)) {
    if(typeof data.policy!=='string'||!Object.hasOwn(policyLabels,data.policy))throw new InputError('请选择原账号的处理方式')
    request.policy=data.policy
  }
  if(operation==='profile'||operation==='invite')request.profile=profileFields(data.profile)
  if(operation==='tasks') {
    if(!Array.isArray(data.taskIds)||!data.taskIds.length)throw new InputError('请选择要转移的任务')
    request.taskIds=[...new Set(data.taskIds.map(id))].sort()
  }
  return request
}

async function checkProfile(db:PoolClient,profile:Profile,except?:string) {
  const conflictRow=await db.query(`SELECT 1 FROM users WHERE id IS DISTINCT FROM $3::uuid AND
    (lower(trim(email)) IN ($1,lower($2)) OR lower(username) IN (lower($2),$1)) LIMIT 1`,
    [profile.email,profile.username,except??null])
  if(conflictRow.rowCount)throw conflict('用户名或邮箱已使用。已有成员请从列表选择，避免重复建号')
}

function projectPlan(item:Item,context:Inventory,request:TransferRequest) {
  const {source,target}=context,{project:p,inventory:s,plan}=item,{operation}=request
  const merge=operation==='merge',moving=operation==='tasks'||merge
  const ownership=s.owner&&(merge||operation==='invite'||operation==='handoff')
  let grant=p.targetGrant
  if(merge){
    if(s.owner && !p.sourceGrant)throw conflict('「'+s.name+'」已撤销原创建人的关联，请先明确移交所有权')
    const original:Membership|null=source.teamRole==='viewer'&&p.sourceGrant?
      {mode:'view',right:p.sourceGrant.right==='limited'?'limited':null,manager:false}:p.sourceGrant
    grant=memberAfterMerge(s.owner,original,p.targetGrant)
  }
  if(operation==='tasks'&&!grant)grant={mode:'view',right:'limited',manager:false}
  const selected=new Set(merge?s.transferable.map(t=>t.id):request.taskIds)
  if(moving&&s.transferable.filter(t=>selected.has(t.id)).length!==selected.size)
    throw conflict('存在已完成、未分配给原账号或不可转移的任务，请重新预览')
  const meta:Record<string,TaskMeta>={...p.task_meta}
  let resources=p.resources,changed=false,combined=0,moved=0,hundredths=0
  if(moving&&target) {
    for(const task of plan)if(selected.has(task.id)){
      const entry=meta[task.id],people=entry.people!
      const from=people.find(m=>m.userId===source.id)!
      try{
        const next=transferAllocation(task,people,source,target,resources,p.project_settings)
        meta[task.id]={...entry,people:next}
        if(next.length<people.length)combined++
      }catch(error){throw conflict('「'+task.name+'」'+(error as Error).message)}
      changed=true
      moved++
      hundredths+=Math.round(from.hours*100)
    }
  }
  // Login handles and the local availability overrides share a name key.
  // Update the live ID-linked allocations only. Never rewrite a literal
  // assignee, a snapshot, a virtual resource or a time log.
  if(operation==='profile'&&(request.profile!.username!==source.username||request.profile!.displayName!==source.displayName)){
    const username=request.profile!.username
    for(const [taskId,entry] of Object.entries(meta)){
      if(!entry.people?.some(p=>p.userId===source.id))continue
      meta[taskId]={...entry,people:entry.people.map(person=>person.userId===source.id
        ?{...person,username,displayName:request.profile!.displayName||undefined}:person)}
      changed=true
    }
    if(username!==source.username&&p.resources.some(r=>r.name===username))throw conflict('「'+p.name+'」已存在与新用户名同名的资源日历，请先核对')
    if(username!==source.username&&p.resources.some(r=>r.name===source.username)&&s.assigned){
      resources=p.resources.map(r=>r.name===source.username?{...r,name:username}:r)
      changed=true
    }
  }
  const original=s.owner?'项目所有者':rightName(p.sourceGrant)
  const effect:MigrationEffect={id:p.id,name:p.name,ownership,moved,combined,hours:hundredths/100,
    oldRight:original,targetRight:ownership?'项目所有者':moving?rightName(grant):original,
    kept:s.assigned-moved,loggedMinutes:p.loggedMinutes}
  return {effect,changed,grant,meta,resources,taskIds:[...selected],project:p}
}

async function validate(db:PoolClient,context:Inventory,request:TransferRequest,rows:Item[]) {
  const {source,otherProjects,team}=context,{operation,profile,policy}=request
  const p=rows[0]?.project
  if(source.mergedInto)throw conflict('原账号已合并，仅保留历史')
  if(source.disabled!==(operation==='enable'))throw conflict('账号状态已变化，请重新加载')
  if(request.project&&!p)throw new InputError('项目不属于当前可管理范围',403)
  if((operation==='disable'||operation==='merge')&&source.isOwner)
    throw conflict('工作区所有者不能停用或合并')
  if(operation==='merge'&&(otherProjects||source.teamCount!==1))
    throw conflict('有其他团队、已归档或无权管理的项目，请分项目交接')
  if(operation==='disable'&&(source.teamCount!==1||otherProjects))
    throw conflict('账号仍有关联的其他工作区或未核对的项目，请先逐个处理')
  if(operation==='disable'&&rows.some(r=>r.inventory.owner))throw conflict('请先移交原账号拥有的项目')
  if((operation==='merge'||operation==='disable'||operation==='handoff'||operation==='profile')&&rows.some(r=>r.project.pending))
    throw conflict('有待完成的交接邀请，请先完成或撤销')
  if(operation==='handoff'||operation==='invite'){
    if(!rows[0].inventory.owner||source.teamRole==='owner')throw conflict('只能移交原账号拥有的项目，工作区所有者请单独管理')
    if(policy==='disable')await assertSingleProject(db,team,p.id,source.id)
  }
  if(operation==='cancel'&&!p?.pending)throw conflict('该项目没有待处理交接')
  if(operation==='profile') {
    if(profile!.username===source.username&&profile!.email===source.email&&profile!.displayName===source.displayName)
      throw new InputError('请先修改账号资料')
    if(profile!.username!==source.username && otherProjects)throw conflict('还有未能核对的项目，请先处理其他工作区或已归档项目')
    await checkProfile(db,profile!,source.id)
    if(profile!.email!==source.email && (await db.query(`SELECT 1 FROM team_email_invites WHERE status='pending'
      AND expires_at>now() AND email IN ($1,lower(trim($2::text))) LIMIT 1`,[profile!.email,source.email])).rowCount)
      throw conflict('原邮箱或新邮箱还有有效邀请，请先接受或撤销邀请')
  }
  if(operation==='invite') {
    if(p.pending&&(p.pending.email!==profile!.email||p.pending.username!==profile!.username))
      throw conflict('已发出交接邀请，如要更换接收人，请先撤销')
    await checkProfile(db,profile!,p.pending?.userId)
    if(!p.pending&&(await db.query(`SELECT 1 FROM team_email_invites WHERE email=$1 AND status='pending' AND expires_at>now() LIMIT 1`,
      [profile!.email])).rowCount)throw conflict('该邮箱已有待处理邀请，请先核对')
  }
  if(operation==='enable'||(operation==='invite'&&!p.pending)){
    const seats=await db.query('SELECT 1 FROM team_seats($1) WHERE active+reserved>=seat_limit',[team])
    if(seats.rowCount)throw conflict('可用席位不足，请先释放席位')
  }
}

function describe(context:Inventory,request:TransferRequest,rows:Item[],effects:MigrationEffect[]) {
  const {source,target}=context,{operation,profile,policy}=request
  const notes:string[]=[]
  let summary:string
  const project='「'+rows[0]?.project.name+'」'
  const total=effects.reduce((n,e)=>n+e.moved,0)
  switch(operation) {
    case 'invite':
      summary=project+'由 '+source.username+' 移交给 '+profile!.username+'，待本人激活'
      notes.push('预留一个个人席位。本人设置密码并确认接管后才移交，届时'+policyLabels[policy!]+'。')
      if(rows[0].project.pending)notes.push('将更新原交接邀请，旧链接立即失效。')
      notes.push('提交后可选择发送邮件或复制专用链接，7 天内有效。')
      break
    case 'cancel':
      summary='撤销'+project+'的交接邀请，原账号保持不变'
      notes.push('旧链接将失效。待激活的账号仍保留，可在团队成员中移除以释放席位。')
      break
    case 'handoff':
      summary=project+'由 '+source.username+' 移交给 '+target!.username
      notes.push('接收人将获得项目管理、成员、排期和成本权限。'+policyLabels[policy!]+'。')
      break
    case 'tasks':
      summary='将'+project+'的 '+total+' 项未完成任务转给 '+target!.username
      notes.push(rows[0].project.targetGrant?'接收人保留原项目权限。':'接收人将作为受限成员加入，可查看全部任务，仅能在本人任务上协作。')
      break
    case 'merge':
      summary='将 '+source.username+' 的 '+rows.length+' 个项目和 '+total+' 项未完成任务合并到 '+target!.username
      notes.push('仅适用于同一人。原账号将永久停用，移除原项目关联并释放席位，历史署名保留。')
      notes.push('移交原有项目所有权。其余项目优先保留接收人已有权限，未加入的沿用原项目授权。工作区管理权不转移。')
      break
    case 'profile':
      summary='更新 '+source.username+' 的个人资料，登录名为 '+profile!.username
      notes.push('此操作影响本人在全部工作区的账号资料。保留用户 ID、密码和项目授权，现有登录将失效。仅用于同一人。')
      break
    case 'disable':
      summary='停用 '+source.username+' 的登录并释放席位'
      notes.push('现有登录和相关待处理邀请失效，项目关联及任务保留。恢复时需要可用席位。')
      break
    case 'enable':
      summary='恢复 '+source.username+' 的登录及原有授权'
      notes.push('占用一个工作区席位，需要使用账号密码重新登录。')
  }
  const combined=effects.reduce((n,e)=>n+e.combined,0)
  if(combined)notes.push('其中 '+combined+' 项已有接收人，将合并工时和已转换成本。')
  if(total)notes.push('按任务 ID 转移分配与预计工时。接收人的日历可能影响自动分摊。')
  notes.push('历史版本、基线、状态日期、已登记工时及仅填写姓名的任务保持原样。')
  return {summary,notes}
}

async function inviteOwner(db:PoolClient,actor:JwtPayload,source:string,item:Item,request:TransferRequest):Promise<EnrollmentResult> {
  const p=item.project,profile=request.profile!
  const project={id:p.id,user_id:p.user_id,project_access:'edit' as const,project_right:'admin' as const}
  const receipt=p.pending?{
    ...await renewActivation(db,actor,project,p.pending.userId,true),
    member:{id:p.pending.userId,username:p.pending.username,pending:true},created:false,joined:false,
  }:await enrollProjectMember(db,actor,project,{name:profile.username,email:profile.email,access:'limited'})
  if((!p.pending&&!receipt.created)||receipt.member.username!==profile.username||!receipt.links.length)
    throw conflict('个人账号已存在，请确认后选择已有成员')
  const target=receipt.member.id
  const updated=await db.query(`UPDATE users SET display_name=$2 WHERE id=$1 AND pending_activation
    AND pending_created_by=$3 AND lower(trim(email))=$4`,[target,profile.displayName,actor.userId,profile.email])
  if(!updated.rowCount)throw conflict('个人账号状态已变更')
  const bound=await db.query(`UPDATE team_email_invites SET handoff_source_id=$1,handoff_policy=$2
    WHERE digest=$3 AND project_id=$4 AND activation_user_id=$5 AND status='pending'`,
    [source,request.policy,inviteDigest(receipt.links[0].path.split('#')[1]),p.id,target])
  if(!bound.rowCount)throw conflict('无法绑定交接邀请')
  return receipt
}

export async function prepareMigration(db:PoolClient,actor:JwtPayload,request:TransferRequest,apply:boolean,
  proof?:unknown,confirmation?:unknown):Promise<MigrationPreview> {
  const {operation,profile}=request
  const context=await loadInventory(db,actor,request.source,request.target,apply)
  const {team,source,target,inventories}=context
  const rows=inventories.filter(row=>!request.project||row.project.id===request.project)
  await validate(db,context,request,rows)
  const plans=rows.map(p=>projectPlan(p,context,request))
  const effects=plans.map(p=>p.effect)
  const {summary,notes}=describe(context,request,rows,effects)
  // Never trust client-side counts or grants. Rebuild from a consistent
  // snapshot at execution and make any stale preview fail closed.
  const hash=createHash('sha256').update(JSON.stringify({team,actor:actor.userId,request,source,target,rows,effects})).digest('hex')
  const recipient=profile??(target?{username:target.username,email:target.email,displayName:target.displayName}:undefined)
  const preview:MigrationPreview={summary,notes,effects,source:publicIdentity(source),operation,proof:hash,recipient}
  if(!apply)return preview
  if(proof!==hash || confirmation!==source.username)throw conflict('预览已变化或确认信息不一致，请重新核对后提交')
  let targetId=target?.id??null
  if(operation==='profile'){
    await db.query(`UPDATE users SET username=$2,display_name=$3,email=$4,session_version=session_version+1,updated_at=now()
      WHERE id=$1`,[source.id,profile!.username,profile!.displayName,profile!.email])
  }else if(operation==='invite'){
    preview.receipt=await inviteOwner(db,actor,source.id,rows[0],request)
    targetId=preview.receipt.member.id
  }else if(operation==='cancel'){
    const canceled=await db.query("UPDATE team_email_invites SET status='revoked' WHERE id=$1 AND status='pending'",[rows[0].project.pending!.id])
    if(!canceled.rowCount)throw conflict('邀请状态已变化')
  }else if(operation==='enable'){
    await db.query('UPDATE users SET disabled_at=NULL,session_version=session_version+1,updated_at=now() WHERE id=$1',[source.id])
  }
  for(const plan of plans){
    const {project:p,effect}=plan
    if(target && (operation==='merge'||operation==='tasks'||operation==='handoff')){
      if(effect.ownership)await changeOwner(db,team,p.id,source.id,target.id,actor.userId)
      if(plan.grant&&(!p.targetGrant||effect.ownership&&operation==='merge')&&operation!=='handoff')
        await grantMembership(db,p.id,target.id,plan.grant,actor.userId)
    }
    if(plan.changed){
      const updated=await db.query(`UPDATE project_workspace SET task_meta=$2::jsonb,resources=$3::jsonb,
        revision=revision+1,updated_at=now() WHERE project_id=$1 AND revision=$4`,
        [p.id,JSON.stringify(plan.meta),JSON.stringify(plan.resources),p.revision])
      if(!updated.rowCount)throw conflict('人员分配已变化，请重新预览')
    }
    if(operation==='handoff'||operation==='merge')
      await retireFromProject(db,team,p.id,source.id,operation==='merge'?'revoke':request.policy!)
  }
  if(operation==='disable'||operation==='merge')await disableAccount(db,source.id,targetId)
  await auditMigration(db,team,actor.userId,source.id,targetId,operation,{
    summary,previousUsername:source.username,username:profile?.username,policy:request.policy,
    projects:plans.map(({effect,project,taskIds})=>({...effect,sourceGrant:project.sourceGrant,previousGrant:project.targetGrant,taskIds})),
  })
  return preview
}
