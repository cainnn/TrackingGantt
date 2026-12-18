import { isUuid } from './projectAccessPolicy'

/** A project login has no workspace membership or write actions. Unknown routes
 * are denied until they have an explicit project-scoped read implementation. */
export function projectViewStatus(project:string,method:string,path:string,params:URLSearchParams):200|403|404 {
  if(method!=='GET'&&method!=='HEAD')return 403
  if(path==='/api/auth/session'||path==='/api/projects')return 200
  if(['/api/workspace/dashboard','/api/workspace/resources','/api/team-directory'].includes(path)){
    if(params.has('candidates')||params.getAll('project').length!==1)return 403
    return params.get('project')===project?200:404
  }
  const [,api,route,resource,detail,...extra]=path.split('/')
  if(api!=='api'||!resource||extra.length)return 403
  if(!['projects','tasks','dependencies','project-lines','versions'].includes(route))return 403
  if(resource.toLowerCase()!==project)return 404
  if(!detail)return 200
  if(route==='projects'&&['workspace','view-preferences','baseline-history','status-versions','sheets'].includes(detail))return 200
  if(route==='versions'&&['diff','weekly-diff'].includes(detail))return 200
  if(route==='tasks'&&(['changelog','retrolog'].includes(detail)||isUuid(detail)))return 200
  return 403
}

export type ViewerAction='create'|'reset'|'disable'|'enable'
export interface ProjectViewer {
  username:string
  revision:number
  disabled:boolean
  lastLogin:string|null
}
export interface ViewerReceipt {
  viewer:ProjectViewer
  password?:string
}

export function validViewerUsername(value:string){
  return /^[\p{Script=Han}A-Za-z0-9][\p{Script=Han}A-Za-z0-9._-]{1,49}$/u.test(value)
    && !['admin','administrator','root','view'].includes(value.toLowerCase())
}

export const viewerAssignmentError='项目查看账号不能被分配任务，请选择实际负责人'
export function isViewerAssignmentError(err:unknown){
  return (err as {constraint?:string}|null)?.constraint==='project_view_not_assignable'
}
