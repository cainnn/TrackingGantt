'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { User } from '@/types'
import { useAppDispatch } from '@/store/hooks'
import { setCredentials, updateSubscription } from '@/store/slices/authSlice'
import { setProjects } from '@/store/slices/projectSlice'
import { postTeam, teamRequest } from '@/lib/client/teamRequest'
import { bytesLabel, CYCLE_NAMES, PLAN_NAMES, formatUsd, isPlan, type SubscriptionDetails as Details } from '@/lib/subscription'
import WorkspaceIcon from '../WorkspaceIcon'
import Plans from './Plans'
import Confirmation,{time,type Review} from './Confirmation'
import History from './History'

type Tab='plans'|'history'|'queue'
export default function Membership({team,openTeams}:{team:string;openTeams:()=>void}) {
  const dispatch=useAppDispatch()
  const [data,setData]=useState<Details|null>(null),[review,showReview]=useState<Review|null>(null)
  const [tab,setTab]=useState<Tab>('plans')
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[loading,load]=useState(true)
  const [success,announce]=useState('')
  const version=useRef(0)
  const refresh=useCallback(async()=>{
    const v=++version.current
    load(true)
    try {
      const state=await teamRequest<Details>('/api/subscription',{cache:'no-store'})
      if(v!==version.current)return
      if(state.teamId!==team)throw new Error('当前工作区已切换，请重新打开页面')
      setData(state)
      dispatch(updateSubscription({team,subscription:state.summary}))
    }catch(e){if(v===version.current)setError((e as Error).message)}
    finally{if(v===version.current)load(false)}
  },[dispatch,team])
  useEffect(()=>{void refresh();return()=>{version.current++}},[refresh])
  useEffect(()=>{
    if (review || busy)return
    const update=()=>{if(document.visibilityState==='visible')void refresh()}
    window.addEventListener('focus',update)
    return()=>window.removeEventListener('focus',update)
  },[review,busy,refresh])
  function open(value:Review|null) {
    setError('');announce('');showReview(value)
  }
  async function submit(request:Record<string,unknown>) {
    if (!data || busy || !review)return
    setBusy(true);setError('')
    try{
      await postTeam('/api/subscription',{teamId:team,revision:data.revision,...request})
      showReview(null)
      announce({apply:'申请已提交，等待系统管理员审批',activate:'套餐已开通',approve:'申请已批准，新套餐已生效',
        decline:'已退回申请',withdraw:'申请已撤回',renewal:'已更新续期设置',restore:'已恢复原有授权'}[review.action])
      setTab('plans')
      await refresh()
      document.querySelector('.sub-page')?.scrollIntoView({block:'start'})
    }catch(e){setError((e as Error).message)}
    finally{setBusy(false)}
  }
  async function switchTo(target:string){
    if(target===team){setTab('plans');return}
    setBusy(true);setError('')
    try{
      const session=await postTeam<{user:User;token:string}>('/api/teams',{action:'switch',team:target})
      dispatch(setProjects([]))
      dispatch(setCredentials(session))
    }catch(e){setError((e as Error).message)}
    finally{setBusy(false)}
  }
  const reload=<button className="sub-reload" disabled={busy||loading} onClick={()=>{announce('');setError('');void refresh()}}><WorkspaceIcon name="history" size={16}/>{loading?'读取中…':'刷新'}</button>
  if(!data)return <section className="sub-page" aria-busy={loading}>{error?<p role="alert">{error}</p>:<p>正在读取会员信息…</p>}{reload}</section>
  const {name,summary,seats,virtual,storage,billing,manage,pending,administrator,queue}=data
  const {plan,expired,autoRenew,endsAt,daysLeft}=summary
  const used=seats.active+seats.reserved
  const total=seats.seat_limit
  const max=total??Math.max(used,1)
  return <section className="sub-page" aria-label="工作区会员">
    <header className="sub-toolbar"><h2 title={name}>{name}</h2><span>本机授权</span>{reload}</header>
    {!review&&error&&<p role="alert">{error}</p>}
    {success&&<p role="status" className="sub-success">{success}</p>}
    {expired&&<p className="sub-expired" role="alert">会员已到期，项目与分享链接已暂停，原有数据仍保留。{manage?'请选择套餐恢复使用。':'请联系工作区所有者重新开通。'}</p>}
    <div className="sub-summary">
      <div className="sub-current">
        <div className="sub-summary-title"><span>当前套餐</span>{billing?.cycle&&<span>{CYCLE_NAMES[billing.cycle]}</span>}</div>
        <h3>{PLAN_NAMES[plan]} <span className="sub-badge" data-expired={expired}>{expired?'已到期':plan==='legacy'?'长期有效':plan==='trial'?`剩余 ${daysLeft} 天`:autoRenew?'自动续期':'到期停止'}</span></h3>
        <p>{endsAt?`${expired?'到期时间':autoRenew?'下次续期':'有效期至'} ${time(endsAt)}`:'保留全部功能，无需续期'}</p>
        {billing&&isPlan(plan)&&<div className="sub-actions">
          {!expired&&<button onClick={()=>open({action:'renewal'})}>{autoRenew?'取消自动续期':'开启自动续期'}</button>}
          {administrator&&billing.legacyEligible&&!pending&&<button onClick={()=>open({action:'restore'})}>恢复原有授权</button>}
        </div>}
      </div>
      <div className="sub-usage">
        <div className="sub-summary-title"><span>席位使用</span><button onClick={openTeams}>{expired?'切换工作区':'团队与资源'} <WorkspaceIcon name="right" size={13}/></button></div>
        <h3>{used} <small>/ {total??'不限'} 席</small></h3>
        <div className="sub-track" role="img" aria-label={'已用 '+used+' 席'}>
          <i style={{width:seats.active/max*100+'%'}}/><i style={{width:seats.reserved/max*100+'%'}}/>
        </div>
        <p><i/>已激活 {seats.active}<i/>邀请预留 {seats.reserved}{total!==null&&<> · 可用 {total-used}</>}</p>
      </div>
      <div className="sub-period">
        <div className="sub-summary-title">{billing&&isPlan(plan)?'每期参考金额':'虚拟资源'}</div>
        {billing&&isPlan(plan)?<>
          <h3>{formatUsd(billing.totalCents)} <small>USD</small></h3>
          <p>{billing.balanceCents?'可抵扣余额 '+formatUsd(billing.balanceCents):'无实际扣款'}</p>
          <button onClick={()=>setTab('history')}>查看变更记录</button>
        </>:<><h3>{virtual} <small>个</small></h3><p>不占用席位，无法登录</p></>}
      </div>
      {storage&&<div className="sub-storage">
        <WorkspaceIcon name="file" size={15}/>附件空间
        <span>{bytesLabel(storage.used)} / {storage.limit===null?'不限':bytesLabel(storage.limit)}</span>
        {storage.limit!=null&&storage.used>=storage.limit&&<span className="sub-warning">空间已满，现有文件仍可下载</span>}
        {billing&&isPlan(plan)&&<span>虚拟资源 {virtual} 个 · 不占席位</span>}
      </div>}
    </div>
    {pending&&<div className="sub-pending">
      <div><h3>待审批 · {PLAN_NAMES[pending.plan]} · {CYCLE_NAMES[pending.cycle]} · {pending.seats} 席</h3>
        <p>{pending.requester} 于 {time(pending.requestedAt)} 提交 · 每期 {formatUsd(pending.totalCents)}</p></div>
      <div className="sub-actions">{administrator?<><button onClick={()=>open({action:'decline'})}>退回</button>
        <button className="sub-primary" onClick={()=>open({action:'approve'})}>审核申请</button></>:
        <button onClick={()=>open({action:'withdraw'})}>撤回申请</button>}</div>
    </div>}
    {!pending&&data.events[0]?.kind==='decline'&&<p className="sub-expired">上次申请已退回。{data.events[0].detail.note}</p>}
    {!manage&&<p className="sub-note">会员由工作区所有者管理。开通套餐不会改变你的项目权限。</p>}
    <nav className="sub-tabs" aria-label="会员设置">
      <button aria-current={tab==='plans'?'page':undefined} onClick={()=>setTab('plans')}>套餐与权益</button>
      {manage&&<button aria-current={tab==='history'?'page':undefined} onClick={()=>setTab('history')}>变更记录</button>}
      {administrator&&<button aria-current={tab==='queue'?'page':undefined} onClick={()=>setTab('queue')}>开通申请 <span>{queue.length}</span></button>}
    </nav>
    {tab==='plans'&&<Plans key={data.revision} data={data} choose={choice=>open({action:administrator?'activate':'apply',choice})}/>}
    {tab==='history'&&manage&&<History key={data.revision} data={data}/>}
    {tab==='queue'&&administrator&&<section className="sub-history">
      {!queue.length&&<p>所有工作区的开通申请均已处理。</p>}
      {queue.map(item=><article key={item.teamId}><WorkspaceIcon name="folder" size={18}/>
        <div><strong>{item.name}</strong><small>{PLAN_NAMES[item.plan]} · {item.seats} 席 · {time(item.requestedAt)}</small></div>
        <button disabled={busy} className="sub-review" onClick={()=>switchTo(item.teamId)}>{team===item.teamId?'查看申请':'切换并查看'}</button>
      </article>)}
    </section>}
    {review&&<Confirmation data={data} review={review} busy={busy} error={error} cancel={()=>open(null)} submit={submit}/>}
  </section>
}
