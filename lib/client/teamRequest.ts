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

export type ProjectCandidate={id:string;username:string}
export async function projectCandidates(project:string) {
  const result=await teamRequest<{members:ProjectCandidate[]}>('/api/team-directory?'+new URLSearchParams({project,candidates:'1'}))
  return result.members
}
