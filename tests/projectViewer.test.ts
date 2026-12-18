import { test } from 'node:test'
import assert from 'node:assert/strict'
import { projectViewStatus,validViewerUsername,isViewerAssignmentError } from '../lib/projectViewer'
import { canViewAllProjects,managesWorkspace,projectAccessSql } from '../lib/projectAccessPolicy'

const project='22446688-abcd-4321-8abc-000000000001'
const other='22446688-abcd-4321-8abc-000000000002'
function status(route:string,method='GET'){
  const uri=new URL('/api/'+route,'https://example.invalid')
  return projectViewStatus(project,method,uri.pathname,uri.searchParams)
}

test('project logins are limited to read requests for one active project',()=>{
  for(const path of ['auth/session','projects','projects/'+project,'projects/'+project+'/workspace',
    'projects/'+project+'/baseline-history','tasks/'+project,'tasks/'+project+'/'+other,
    'dependencies/'+project,'versions/'+project+'/diff','team-directory?project='+project,
    'workspace/resources?project='+project,'workspace/dashboard?date=2026-12-10&project='+project]){
    assert.equal(status(path),200,path)
    assert.equal(status(path,'HEAD'),200,path)
    for(const method of ['POST','PUT','PATCH','DELETE'])assert.equal(status(path,method),403,path)
  }
  for(const path of ['workspace/resources?project='+other,'tasks/'+other+'/'+project,'projects/'+other+'/workspace'])
    assert.equal(status(path),404,path)
  for(const path of ['workspace/dashboard?project='+project+'&project='+other,
    'team-directory?project='+project+'&candidates=1','users','teams','team-directory/project-viewer?project='+project,
    'workspace/overview','workspace/discussions','workspace/resources','projects/'+project+'/share',
    'projects/'+project+'/workspace/more','tasks/'+project+'/anything','subscription','new-feature/'+project])
    assert.equal(status(path),403,path)
})

test('view login SQL requires a live binding and cannot inherit manager or archive privileges',()=>{
  const actor={userId:'viewer',teamId:'team',role:'view' as const,username:'v',viewProjectId:project,teamRole:'owner'}
  assert.equal(canViewAllProjects(actor),false)
  assert.equal(managesWorkspace({...actor,role:'administrator'}),false)
  const grant=projectAccessSql(actor,4,'scoped')
  assert.deepEqual(grant.values,['team',project,'viewer'])
  for(const term of ['p.team_id=$4','p.id=$5','pv.id=$6','pv.view_project_id=p.id','pv.disabled_at IS NULL','p.archived_at IS NULL'])
    assert.ok(grant.sql.includes(term),term)
  assert.equal(projectAccessSql(actor,1,'manage').sql,'FALSE')
  assert.equal(projectAccessSql(actor,1,'full','archived').sql,'FALSE')
  assert.equal(projectAccessSql({...actor,role:'admin'}).sql,'FALSE')
  assert.equal(projectAccessSql({...actor,shareProjectId:other}).sql,'FALSE')
  assert.equal(projectAccessSql({...actor,teamId:undefined}).sql,'FALSE')
})

test('viewer names keep ordinary account identifiers distinct from mail and system names',()=>{
  for(const name of ['Demo_view','项目查看','工程-2.0','a'.repeat(50)])assert.ok(validViewerUsername(name))
  for(const name of ['','x','_test','项目 查看','foo@example.invalid','a'.repeat(51),'ADMIN','View','Root','admin\n'])
    assert.equal(validViewerUsername(name),false)
  assert.equal(isViewerAssignmentError({constraint:'project_view_not_assignable'}),true)
  assert.equal(isViewerAssignmentError({constraint:'team_seats_limit'}),false)
  assert.equal(isViewerAssignmentError(null),false)
})
