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

test('whole project queries exclude restricted membership by default', () => {
  const user={userId:'a',username:'a',role:'admin' as const,teamId:'b'}
  assert.match(projectAccessSql(user).sql,/project_right IS DISTINCT FROM 'limited'/)
  const scoped=projectAccessSql(user,3,'scoped')
  assert.match(scoped.sql,/pm.user_id=\$4::uuid/)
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
