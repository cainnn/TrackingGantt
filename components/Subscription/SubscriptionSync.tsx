'use client'
import {useEffect, useRef, useState} from 'react'
import {useAppDispatch,useAppSelector} from '@/store/hooks'
import {updateSubscription} from '@/store/slices/authSlice'
import {authFetch} from '@/lib/client/authFetch'

// Refresh the grant without reloading the project, replacing a draft, or
// trusting an event or a session belonging to another workspace.
export default function SubscriptionSync({project}:{project:boolean}) {
  const dispatch=useAppDispatch()
  const user=useAppSelector(s=>s.auth.user)
  const [message,setMessage]=useState('')
  const modal=useRef<HTMLDialogElement>(null)
  const team=user?.teamId,actor=user?.id,sub=user?.subscription
  const suspended=project && sub?.expired
  useEffect(()=>{
    if(!suspended)return
    const el=modal.current!
    el.showModal()
    return()=>el.close()
  },[suspended])
  useEffect(()=>{
    if(!team || !sub)return
    let active=true,busy=false
    const check=async()=>{
      if(document.visibilityState==='hidden' || busy)return
      busy=true
      try{
        const res=await authFetch('/api/auth/session',{cache:'no-store'})
        const next=res.ok?(await res.json()).value?.user:null
        if(!active)return
        if(next?.teamId===team && next.id===actor && next.subscription){
          dispatch(updateSubscription({team,subscription:next.subscription}))
          setMessage(next.subscription.expired?'当前授权仍未恢复。':'')
        }else setMessage('当前登录或工作区已更改，请切回原工作区再检查。')
      }catch{if(active)setMessage('暂时无法检查，请稍后重试。')}
      finally{busy=false}
    }
    window.addEventListener('focus',check)
    document.addEventListener('visibilitychange',check)
    window.addEventListener('subscription-check',check)
    const interval=window.setInterval(check,sub.plan==='legacy'?300000:60000)
    const untilEnd=sub.endsAt?Date.parse(sub.endsAt)-Date.now():Infinity
    const timeout=!sub.expired&&untilEnd>=0&&untilEnd<2147480000?window.setTimeout(check,untilEnd+100):undefined
    return()=>{
      active=false
      window.removeEventListener('focus',check)
      window.removeEventListener('subscription-check',check)
      document.removeEventListener('visibilitychange',check)
      clearInterval(interval);clearTimeout(timeout)
    }
  },[actor,team,sub,dispatch])
  if(!suspended)return null
  return <dialog ref={modal} className="sub-dialog sub-suspended" onCancel={e=>e.preventDefault()} aria-labelledby="sub-paused">
    <header><h2 id="sub-paused">工作区会员已到期</h2></header>
    <div className="sub-dialog-body"><p>当前项目已暂停。请保留这个页面，恢复会员后可继续编辑未保存的草稿。</p>
      {message&&<p role="status">{message}</p>}</div>
    <footer><button type="button" onClick={()=>{setMessage('正在检查…');window.dispatchEvent(new Event('subscription-check'))}}>重新检查</button>
      <a href="/dashboard?view=subscription" target="_blank" rel="noopener" className="sub-primary">打开会员中心</a></footer>
  </dialog>
}
