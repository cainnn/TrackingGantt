import {pinyin} from 'pinyin-pro'
import {reservedUsername} from './accountScope'
import type {RegistrationRow} from '../assignedRegistration'

// This module runs only on the server. No assignee list is sent to a transliteration service.
const organizations = /(?:公司|集团|分局|中心|部门|单位|团队|工作组|项目组|设计院|工程队|施工队|供应商|厂商|监理|管理员|负责人|项目经理|移动|电信|联通|华为|中兴|中移建|中移铁通|杭研|未分配|未指定|待确定|待定|暂无|全部人员|所有人)|(?:部|局|处|室|组|院|队|办|站|科|厂|方|人员|工程师)$/
const nonMembers = /^(?:none|null|undefined|unassigned|n\/?a|tbd|tbc|team|everyone|test|system|support|hr|qa|it|ops|pm|vendor|guest|view)$/i

export function assignedLoginName(input:string):string|null {
  const value=input.trim()
  if(!value || reservedUsername(value) || nonMembers.test(value))return null
  if(/^[A-Za-z][A-Za-z0-9_.-]{0,49}$/.test(value))return value
  if(!/^\p{Script=Han}{2,5}$/u.test(value)||organizations.test(value))return null
  const username=pinyin(value,{type:'array',toneType:'none',surname:'head',v:true}).join('').toLowerCase()
  return /^[a-z]{1,50}$/.test(username)&&!reservedUsername(username)&&!nonMembers.test(username)?username:null
}

export interface Candidate {
  id:string
  username:string
  displayName:string|null
  role:string
  pending:boolean
  disabled:boolean
  teamRole:string|null
  access:string|null
  right:string|null
}
export type RegistrationGroup = {
  name:string
  username:string|null
  ids:string[]
}
export function registrationGroups(tasks:{id:string;name:string}[]):RegistrationGroup[]{
  const map=new Map<string,RegistrationGroup>()
  for(const task of tasks){
    const name=task.name.trim()
    if(!name)continue
    const key=name.toLowerCase()
    let group=map.get(key)
    if(!group){
      group={name,username:assignedLoginName(name),ids:[]}
      map.set(key,group)
    }
    group.ids.push(task.id)
  }
  return [...map.values()]
}

/** A matching transliteration alone is a suggestion, never a grant. */
export function matchRegistrations(groups:RegistrationGroup[],accounts:Candidate[],reserved:string[]) {
  const people=new Map<string,Set<Candidate>>()
  const names=new Map<string,number>()
  const blocked=new Set(reserved.map(s=>s.toLowerCase()))
  for(const group of groups)if(group.username){
    const key=group.username.toLowerCase()
    names.set(key,(names.get(key)??0)+1)
  }
  for(const u of accounts){
    for(const s of [u.username,u.displayName])if(s){
      const key=s.trim().toLowerCase()
      if(!people.has(key))people.set(key,new Set())
      people.get(key)!.add(u)
    }
  }
  const plans=groups.map(group=>{
    const {name,username,ids}=group
    const row:RegistrationRow={name,username:null,tasks:ids.length,action:'skip',reason:'',inProject:false}
    function skip(reason:string){return {row:{...row,reason},ids,account:null}}
    if(!username)return skip('单位、岗位、多人或无法识别的姓名')
    const login=username.toLowerCase(), original=name.toLowerCase()
    if(blocked.has(original)||blocked.has(login))return skip('同名虚拟资源、项目日历或已占用的登录名，请人工核对')
    if(names.get(login)!==1)return skip('不同姓名对应相同拼音，请分别核对')
    const exact=people.get(original)
    const matches=new Set([...(exact??[]),...(people.get(login)??[])])
    if(matches.size>1)return skip('同名账号不唯一，请人工选择')
    const account=[...matches][0]
    if(!account){
      return {row:{...row,username,action:'create' as const,reason:'新建受限成员'},ids,account:null}
    }
    if(!account.teamRole||account.disabled||account.role==='administrator'||account.teamRole==='owner')
      return skip('账号不可用或受保护，请人工核对')
    if(account.pending)return skip('已有待激活邀请，请先完成激活')
    if(account.teamRole==='viewer'&&!account.access)return skip('只读成员需要另行授权')
    if(account.displayName&&account.displayName.trim().toLowerCase()!==original&&login!==original)
      return skip('拼音相同，姓名不同，请人工核对')
    const ambiguous=!exact?.has(account)
    const matched:RegistrationRow={...row,username:account.username,inProject:!!account.access,
      action:ambiguous?'confirm':'reuse',
      reason:ambiguous?'仅拼音相同，请确认本人':account.access?'沿用项目权限':'已有账号，加入为受限成员'}
    return {row:matched,ids,account}
  })
  // Two different labels must not be silently combined onto one identity.
  const counts=new Map<string,number>()
  for(const {account} of plans)if(account)counts.set(account.id,(counts.get(account.id)??0)+1)
  return plans.map(p=>p.account&&counts.get(p.account.id)!>1
    ?{...p,account:null,row:{...p.row,username:null,action:'skip' as const,reason:'多个名称指向同一账号，请核对'}}
    :p)
}
