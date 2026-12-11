import {useCallback,useEffect,useState} from 'react'
import type {ResourceDirectory} from '../teamWorkspace'
import {postTeam,teamRequest} from './teamRequest'
export function useResourceDirectory(project:string,enabled:boolean,workspaceRevision?:number) {
  const [data,setData]=useState<ResourceDirectory|null>(null)
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0)
  const reload=useCallback(()=>setRefresh(n=>n+1),[])
  useEffect(()=>{
    let current=true
    setData(null)
    setError('')
    if (enabled) teamRequest<ResourceDirectory>('/api/workspace/resources?project='+project)
      .then(value=>{if(current)setData(value)}).catch(e=>{if(current)setError(e.message)})
    return ()=>{current=false}
  },[project,enabled,refresh,workspaceRevision])
  async function save(values:Record<string,unknown>) {
    if (!data||busy) return false
    setBusy(true);setError('')
    try {
      await postTeam('/api/workspace/resources',{...values,project,revision:data.revision})
      const latest=await teamRequest<ResourceDirectory>('/api/workspace/resources?project='+project)
      setData(latest)
      return true
    } catch(e){setError((e as Error).message);return false}
    finally{setBusy(false)}
  }
  return {data,error,busy,reload,save}
}
