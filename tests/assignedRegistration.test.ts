import assert from 'node:assert/strict'
import test from 'node:test'
import type {Task} from '../types'
import {firstPasswordError,canManageOwnPassword} from '../lib/firstPassword'
import {suggestedRow} from '../lib/assignedRegistration'
import {assignedLoginName,registrationGroups,matchRegistrations,type Candidate} from '../lib/server/assignmentNames'
import {assignedNames} from '../lib/projectWorkspace'
import {taskEfforts} from '../lib/effort'
import {transferAllocation} from '../lib/accountMigration'

const member:Candidate={id:'id',username:'zhangsan',displayName:'张三',teamRole:'member',
  role:'admin',access:null,right:null,pending:false,disabled:false}
const tasks=(...names:string[])=>registrationGroups(names.map((name,i)=>({name,id:String(i)})))
const plan=(candidate:Partial<Candidate>={})=>matchRegistrations(tasks('张三'),[{...member,...candidate}],[])[0].row

test('full surname-aware pinyin, umlaut, compound surname and case-sensitive Latin spelling',()=>{
  const pairs={'张三':'zhangsan','吕艳':'lvyan','单强':'shanqiang','曾芳':'zengfang',
    '欧阳文':'ouyangwen',' 艾丽 ':'aili','AliceDev':'AliceDev','Alice.Lee-2':'Alice.Lee-2'}
  for(const [name,login] of Object.entries(pairs))assert.equal(assignedLoginName(name),login)
})
test('organization, mixed or multiple labels, protected users and placeholders have no login',()=>{
  for(const name of ['','设计院','采供部','计划部','中移建','维护部','监理','通管局','华为/中兴/杭研',
    '项目经理','未分配','A甲','张三、李四','A B','admin','AdminISTRATOR','root','View','n/a','john@example.invalid',
    'A'.repeat(51),'第三施工队','2j','a#b','周'])assert.equal(assignedLoginName(name),null,name)
})
test('repeat tasks deduplicate names without losing IDs or first spelling',()=>{
  const groups=tasks(' 张三 ','张三','AliceDev','alicedev','  ')
  assert.deepEqual(groups,[{name:'张三',username:'zhangsan',ids:['0','1']},{name:'AliceDev',username:'AliceDev',ids:['2','3']}])
  const items=matchRegistrations(groups,[member],[])
  assert.deepEqual(items.map(p=>[p.row.action,p.row.tasks,suggestedRow(p.row)]),[['reuse',2,true],['create',2,true]])
})
test('matching a login by transliteration requires positive confirmation',()=>{
  const item=plan({displayName:null})
  assert.equal(item.action,'confirm')
  assert.equal(suggestedRow(item),false)
  assert.equal(plan({access:'edit'}).inProject,true)
  assert.equal(plan({username:'张三',displayName:null}).username,'张三')
  assert.equal(plan({username:'old-id'}).username,'old-id')
  assert.equal(plan({displayName:'章三'}).action,'skip')
})
test('ambiguous or protected names never result in silent grants',()=>{
  for(const patch of [{pending:true},{disabled:true},{teamRole:'viewer'},{teamRole:null},{role:'administrator'},{teamRole:'owner'}])
    assert.equal(plan(patch).action,'skip')
  for(const reserved of [['张三'],['ZhangSan']])assert.equal(matchRegistrations(tasks('张三'),[],reserved)[0].row.action,'skip')
  assert.equal(matchRegistrations(tasks('张三'),[member,{...member,id:'b',username:'three'}],[])[0].row.action,'skip')
  for(const group of [tasks('李铭','李明'),tasks('张三','zhangsan'),tasks('张三','three')]){
    const items=matchRegistrations(group,[{...member,username:'three'}],[])
    assert.ok(items.every(p=>p.row.action==='skip'&&!suggestedRow(p.row)))
  }
})
test('retain names and distinguish no estimate from zero on conversion and transfer',()=>{
  const task={assignee:'张三'} as Task
  const person={userId:member.id,username:member.username,displayName:'张三',hours:0,unestimated:true}
  const entry={people:[person]}
  assert.deepEqual(assignedNames(task,entry),['张三'])
  assert.equal(taskEfforts(task,entry,[])[0].hours,null)
  assert.equal(taskEfforts(task,{people:[{...person,unestimated:false}]},[])[0].hours,0)
  const target={id:'new',username:'lisi',displayName:'李四'}
  const moved=transferAllocation(task,[person],member,target,[],undefined)
  assert.equal(moved[0].unestimated,true)
  assert.deepEqual(assignedNames(task,{people:moved}),['李四'])
  assert.deepEqual(assignedNames(task,{people:[]}),[])
})
test('personal password settings exclude shared project logins and the public demo',()=>{
  assert.equal(canManageOwnPassword('view'),false)
  assert.equal(canManageOwnPassword(' VIEW '),false)
  assert.equal(canManageOwnPassword('leader','project'),false)
  assert.equal(canManageOwnPassword('zhangsan',null),true)
  assert.equal(canManageOwnPassword('personal.viewer'),true)
})
test('first password rejects short, recycled, null-containing and bcrypt-truncated values',()=>{
  const login='VeryLongName',initial=login+'-bootstrap'
  for(const value of [null,123,'abc',' '.repeat(14),login,initial,'  '+initial.toLowerCase(),'汉'.repeat(25),'a'.repeat(73),'abcdefghijklm\0n'])
    assert.ok(firstPasswordError(login,initial,value))
  for(const value of ['汉'.repeat(24),'1conifer-2forest','a'.repeat(72)])assert.equal(firstPasswordError(login,initial,value),null)
})
