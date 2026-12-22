import test from 'node:test'
import assert from 'node:assert/strict'
import { canSeeBudget, explicitlyAssigned, grantFor, mayParticipate, type ProjectGrant } from '../lib/projectRights'
import { projectAccessSql } from '../lib/projectAccessPolicy'
import { canRecordStatus } from '../lib/statusVersion'

test('only project administrators and editors get a general plan write grant', () => {
  for (const right of ['admin','editor']) assert.deepEqual(grantFor(right),{mode:'edit',right})
  for (const right of ['advanced','limited','commenter']) assert.deepEqual(grantFor(right),{mode:'view',right})
  assert.deepEqual(grantFor('edit'),{mode:'edit',right:null})
  assert.deepEqual(grantFor('view'),{mode:'view',right:null})
  for(const invalid of ['administrator','owner','constructor','__proto__',[],null]) assert.equal(grantFor(invalid),null)
  assert.ok(canSeeBudget('admin'))
  assert.ok(!canSeeBudget('editor'))
})

test('progress, time and attachments require an explicit assignment for contributing roles', () => {
  for(const right of ['advanced','limited','commenter',null] as const){
    const grant:ProjectGrant={project_access:'view',project_right:right}
    for(const kind of ['file','time','progress'] as const) {
      assert.equal(mayParticipate(grant,kind,false),false)
      assert.equal(mayParticipate(grant,kind,true),right==='advanced'||right==='limited')
    }
    assert.equal(mayParticipate(grant,'message',false),right==='commenter'||right==='advanced')
    assert.equal(mayParticipate(grant,'message',true),right!==null)
    if(right) assert.equal(canSeeBudget(right),false)
  }
})

test('matching display names or virtual resources is not a grant', () => {
  const meta={virtualNames:['member'],people:[{userId:'someone-else',username:'member'}]}
  assert.equal(explicitlyAssigned(meta,'member'),false)
  assert.equal(explicitlyAssigned(meta,'someone-else'),true)
  assert.equal(explicitlyAssigned(undefined,'member'),false)
})

test('the entire plan is readable through membership regardless of task assignments or project role', () => {
  const user={userId:'a',username:'a',role:'admin' as const,teamId:'b'}
  const scoped=projectAccessSql(user,3,'scoped')
  assert.deepEqual(projectAccessSql(user,3),scoped)
  assert.doesNotMatch(scoped.sql,/project_right|access_mode|task_meta/)
  assert.match(scoped.sql,/p\.archived_at IS NULL AND p\.team_id = \$3::uuid/)
  assert.match(scoped.sql,/project_memberships pm WHERE pm\.project_id=p\.id/)
  assert.match(scoped.sql,/pm.user_id=\$4::uuid/)
  assert.deepEqual(projectAccessSql({...user,role:'view'},3),scoped)
  assert.match(projectAccessSql(user,3,'manage').sql,/access_mode='edit'/)
  assert.deepEqual(scoped.values,['b','a'])
  assert.equal(projectAccessSql({...user,teamId:undefined}).sql,'FALSE')
})

test('a project administrator can review status without becoming a team manager', () => {
  const member={role:'admin',id:'u',teamRole:'member'}
  const project={user_id:'owner',project_access:'edit',project_right:'admin'}
  assert.equal(canRecordStatus(member,project),true)
  assert.equal(canRecordStatus({...member,role:'view'},project),false)
  assert.equal(canRecordStatus({...member,teamRole:'manager'},{...project,project_right:'editor'}),false)
})

test('workspace ownership alone grants all active projects in the selected team', () => {
  const owner={userId:'a',username:'a',role:'admin' as const,teamId:'b',teamRole:'owner'}
  for (const view of ['full','scoped','manage'] as const) {
    const all=projectAccessSql(owner,3,view)
    assert.deepEqual(all.values,['b'])
    assert.match(all.sql,/p\.archived_at IS NULL AND p\.team_id = \$3::uuid/)
    assert.doesNotMatch(all.sql,/project_memberships/)
    for (const teamRole of ['platform','manager','member','viewer',undefined]) {
      const user={...owner,teamRole,role:teamRole==='platform'?'administrator' as const:'admin' as const}
      const access=projectAccessSql(user,3,view)
      assert.match(access.sql,/pm\.user_id=\$4::uuid/)
      assert.deepEqual(access.values,['b','a'])
    }
  }
  assert.match(projectAccessSql({...owner,teamRole:'manager'},1,'manage').sql,/pm\.project_right='admin'/)
  assert.equal(projectAccessSql({...owner,role:'view'},1,'manage').sql,'FALSE')
  assert.match(projectAccessSql(owner,1,'manage','archived').sql,/archived_at IS NOT NULL/)
  const shared={...owner,shareProjectId:'shared'}
  assert.deepEqual(projectAccessSql(shared).values,['shared'])
  assert.equal(projectAccessSql(shared,1,'manage').sql,'FALSE')
  assert.equal(projectAccessSql(shared,1,'full','archived').sql,'FALSE')
})

import { projectGrantKey, workspaceKey, projectRoleLabel } from '../lib/projectVisibility'
test('live grants distinguish accounts, workspace roles and changes with an unchanged plan', () => {
  const user={id:'u',teamId:'team',role:'admin',teamRole:'manager'}
  const owner={...user,teamRole:'owner'}
  const project={user_id:'other',project_access:'edit' as const}
  assert.equal(workspaceKey(user),workspaceKey({userId:'u',teamId:'team',role:'admin',teamRole:'manager'}))
  for(const next of [owner,{...user,id:'other'},{...user,teamId:'other'},{...user,role:'view'}]) {
    assert.notEqual(workspaceKey(user),workspaceKey(next))
  }
  const limited={...project,project_access:'view' as const,project_right:'limited' as const}
  assert.notEqual(projectGrantKey(limited),projectGrantKey({...limited,project_right:'advanced'}))
  assert.notEqual(projectGrantKey(project),projectGrantKey({...project,is_project_manager:true}))
  assert.equal(projectRoleLabel(owner,project),'工作区所有者')
  assert.equal(projectRoleLabel(user,limited),'受限成员')
  assert.equal(projectRoleLabel(user,{...project,user_id:'u'}),'项目所有者')
  assert.equal(projectRoleLabel({...user,role:'view'},limited),'受限成员 · 只读')
})
