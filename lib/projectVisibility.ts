import type { Project } from '../types'
import { PROJECT_RIGHTS } from './projectRights'

export const WORKSPACE_HEADER = 'X-Gantt-Workspace'
export const PROJECT_SCOPE_HEADER = 'X-Gantt-Project-Scope'

type Actor = { role:string; teamId?:string; teamRole?:string } & ({id:string}|{userId:string})
type Grant = Pick<Project,'project_access'|'project_right'|'is_project_manager'>

// Change detectors for an already authenticated response. Never authorize a
// request from these values or accept them as a client-supplied grant.
export function workspaceKey(user: Actor) {
  return [user.teamId,'userId' in user ? user.userId : user.id,user.teamRole,user.role].join('/')
}

export function projectGrantKey(project: Grant) {
  return [project.project_right,project.project_access,project.is_project_manager ? 'manager' : ''].join('/')
}

export function projectRoleLabel(user: {id:string;role:string;teamRole?:string;viewProjectId?:string|null}, project: Grant & {user_id:string}) {
  if(user.viewProjectId)return '项目查看账号'
  if (user.role==='view') return project.project_right==='limited' ? '受限成员 · 只读' : '只读成员'
  if (project.project_right) return PROJECT_RIGHTS[project.project_right].label
  if (user.teamRole==='owner' && project.user_id!==user.id) return '工作区所有者'
  if (project.project_access==='view') return '只读成员'
  if (project.user_id===user.id) return '项目所有者'
  return project.is_project_manager ? '项目经理' : '项目成员'
}
