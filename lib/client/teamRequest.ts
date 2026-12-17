import { authFetch } from './authFetch'
export async function teamRequest<T>(url:string, init?:RequestInit):Promise<T> {
  const response=await authFetch(url,init)
  const data=await response.json()
  if (!response.ok || !data.ok) throw new Error(data.error||'请求失败，请重试')
  return data.value
}
export function postTeam<T>(url:string, value:unknown) {
  return teamRequest<T>(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)})
}
export async function downloadWorkspaceFile(entry:{id:string;file_name:string}) {
  const res=await authFetch('/api/workspace/activity?download='+encodeURIComponent(entry.id))
  if(!res.ok) throw new Error('下载失败')
  const url=URL.createObjectURL(await res.blob())
  const link=document.createElement('a')
  link.href=url
  link.download=entry.file_name
  link.click()
  setTimeout(()=>URL.revokeObjectURL(url),30000)
}

export type ProjectCandidate={id:string;username:string;displayName?:string;pending?:boolean;viewer?:boolean;workspaceOwner?:boolean}
export function enrollmentOptions(project:string) {
  return teamRequest<{members:ProjectCandidate[];mailReady:boolean}>('/api/team-directory?'+new URLSearchParams({project,candidates:'1'}))
}
export async function projectCandidates(project:string) {
  return (await enrollmentOptions(project)).members
}
