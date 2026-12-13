// Run against an isolated migrated database/app. Only this run's fixture IDs are removed.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const base = process.env.WORKSPACE_TEST_URL || 'http://127.0.0.1:3160';
const users=[], projects=[], portfolios=[];
let root, checks=0;
async function api(token,path,method='GET',body,status=200) {
  const r=await fetch(`${base}/api${path}`,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const data=await r.json();assert.equal(r.status,status,`${method} ${path}: ${JSON.stringify(data)}`);assert.equal(data.ok,status<400);checks++;return data.value;
}
async function run(){
  root=await api(null,'/auth/login','POST',{login:process.env.WORKSPACE_TEST_USER||'admin',password:process.env.WORKSPACE_TEST_PASSWORD||'admin123'});
  const suffix=Date.now().toString(36),password=randomUUID();
  const username=`workspace_${suffix}`;
  const u=await api(root.token,'/users','POST',{username,email:`${username}@example.com`,password,role:'admin'},201);users.push(u.id);
  const member=await api(null,'/auth/login','POST',{login:username,password});
  const viewer=await api(null,'/auth/login','POST',{login:'view',password:'view123'});
  async function project(token,name){const p=await api(token,'/projects','POST',{name:`${name} · ${suffix}`,start_date:'2026-12-01',end_date:'2026-12-31',status_date:'2026-12-07',use_template:false},201);projects.push(p.id);return p}
  const p=await project(root.token,'IDC 网络扩容验证'),q=await project(root.token,'DPI 配套工程验证');
  await api(root.token,'/users/projects','POST',{userId:u.id,projectId:p.id});
  const taskId=randomUUID();
  await api(member.token,`/tasks/${p.id}`,'POST',{id:taskId,name:'设备安装与联调',task_code:'1',assignee:'张工',start_date:'2026-12-04T00:00:00',end_date:'2026-12-10T00:00:00',duration:8640,duration_unit:'minute',auto_schedule:false},201);
  const path=`/projects/${p.id}/workspace`;
  const original=await api(member.token,`/projects/${p.id}`);
  let state=await api(member.token,path);assert.equal(state.health,'none');assert.equal(state.revision,0);
  for(const health of ['on_track','at_risk','off_track','none']){state=await api(member.token,path,'PATCH',{revision:state.revision,action:'health',health});assert.equal(state.health,health)}
  const after=await api(member.token,`/projects/${p.id}`);assert.equal(after.status_date,original.status_date);assert.equal(after.planning_status,original.planning_status);
  await api(member.token,path,'PATCH',{revision:state.revision,action:'health',health:'draft'},400);
  const rev=state.revision;
  const results=await Promise.all(['on_track','at_risk'].map(health=>fetch(`${base}/api${path}`,{method:'PATCH',headers:{'Content-Type':'application/json',Authorization:`Bearer ${member.token}`},body:JSON.stringify({revision:rev,action:'health',health})})));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]); checks++;
  state=await api(member.token,path);
  await api(member.token,path,'PATCH',{revision:state.revision,action:'task',taskId,patch:{stage:'closed',effortHours:24}},409);
  state=await api(member.token,path,'PATCH',{revision:state.revision,action:'task',taskId,patch:{stage:'in_progress',effortHours:24}});
  assert.equal(state.taskMeta[taskId].effortHours,24);assert.equal(state.taskMeta[taskId].stage,'in_progress');
  state=await api(member.token,path,'PATCH',{revision:state.revision,action:'resources',resources:[{name:'张工',hoursPerDay:8}]});
  assert.deepEqual((await api(member.token,path)).resources,[{name:'张工',hoursPerDay:8}]);
  await api(member.token,path,'PATCH',{revision:state.revision,action:'task',taskId:randomUUID(),patch:{stage:'done'}},409);
  await api(member.token,path,'PATCH',{revision:state.revision,action:'resources',resources:[{name:'张工',hoursPerDay:25}]},400);
  await api(member.token,`/projects/${q.id}/workspace`,'GET',undefined,404);
  await api(viewer.token,path,'PATCH',{revision:state.revision,action:'health',health:'none'},403);
  const combo=await api(member.token,'/portfolios','POST',{name:'网络建设项目组合',projectIds:[p.id]},201);portfolios.push({id:combo.id,token:member.token});
  assert.equal((await api(member.token,`/portfolios/${combo.id}`)).tasks.length,1);
  await api(root.token,`/portfolios/${combo.id}`,'GET',undefined,404);
  await api(member.token,'/portfolios','POST',{name:'无权项目',projectIds:[q.id]},403);
  await api(viewer.token,'/portfolios','POST',{name:'只读写入',projectIds:[]},403);
  await api(member.token,`/portfolios/${combo.id}`,'PUT',{revision:combo.revision,name:'新组合名称',projectIds:[p.id]});
  await api(member.token,`/portfolios/${combo.id}`,'PUT',{revision:combo.revision,name:'冲突写入',projectIds:[]},409);
  await api(root.token,'/users/projects','DELETE',{userId:u.id,projectId:p.id});
  assert.equal((await api(member.token,`/portfolios/${combo.id}`)).projects.length,0);
  assert.equal((await api(member.token,`/portfolios/${combo.id}`)).tasks.length,0);
  assert.deepEqual((await api(member.token,'/portfolios'))[0].project_ids,[]);
  await api(root.token,'/users/projects','POST',{userId:u.id,projectId:p.id});
  const share=await api(member.token,'/share-links','POST',{projectId:p.id});
  const guest=await api(null,`/share-links/${share.code}`);
  assert.deepEqual((await api(guest.token,path)).members,[]);
  await api(guest.token,`/tasks/${p.id}`,'POST',{id:randomUUID(),name:'分享项目流程权限',initialStage:'closed'},403);
  await api(guest.token,path,'PATCH',{revision:state.revision,action:'health',health:'none'},403);
  await api(guest.token,'/portfolios','GET',undefined,403);
  const rootCombo=await api(root.token,'/portfolios','POST',{name:'IDC 与 DPI 项目组合',projectIds:[p.id,q.id]},201);portfolios.push({id:rootCombo.id,token:root.token});
  const detail=await api(root.token,`/portfolios/${rootCombo.id}`);assert.equal(detail.projects.length,2);
  await api(root.token,`/portfolios/${rootCombo.id}`,'DELETE',{revision:rootCombo.revision});portfolios.pop();
  await api(root.token,`/projects/${p.id}`);await api(root.token,`/projects/${q.id}`);
  console.log(`PASS: ${checks} API checks (CAS, permissions, revoked membership, share scope, resources, workflow, health, portfolios)`);
  console.log(`Browser fixture: ${base}/projects/${p.id}`);
}
run().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
  if(process.env.WORKSPACE_TEST_KEEP==='1')return;
  for(const f of portfolios.reverse()){try{const d=await api(f.token,`/portfolios/${f.id}`);await api(f.token,`/portfolios/${f.id}`,'DELETE',{revision:d.portfolio.revision})}catch(e){console.error('cleanup portfolio',e.message);process.exitCode=1}}
  if(root){for(const id of projects.reverse())await api(root.token,`/projects/${id}`,'DELETE',{}).catch(e=>{console.error('cleanup project',e.message);process.exitCode=1});for(const id of users)await api(root.token,'/users','DELETE',{userId:id}).catch(e=>{console.error('cleanup user',e.message);process.exitCode=1})}
});
