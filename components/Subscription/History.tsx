'use client'
import {useState} from 'react'
import {CYCLE_NAMES,PLAN_NAMES,formatUsd,type BillingAction,type SubscriptionDetails,type SubscriptionEvent} from '@/lib/subscription'
import {teamRequest} from '@/lib/client/teamRequest'
import {time} from './Confirmation'
import WorkspaceIcon from '../WorkspaceIcon'

const labels:Record<BillingAction,string>={apply:'提交申请',withdraw:'撤回申请',activate:'开通套餐',
  decline:'申请退回',cancel:'取消自动续期',enable:'启用自动续期',renew:'自动续期',restore:'恢复原有授权'}
function description(row:SubscriptionEvent) {
  const d=row.detail
  return [d.plan&&PLAN_NAMES[d.plan],d.cycle&&CYCLE_NAMES[d.cycle],d.seats&&d.seats+' 席',
    d.periods&&d.periods>1?d.periods+' 期':'',d.note].filter(Boolean).join(' · ')
}
function statement(name:string,row:SubscriptionEvent) {
  const d=row.detail
  const lines=['跟踪甘特图 · 本地授权明细',name,'记录编号 #'+row.id,time(row.at),labels[row.kind]+' · '+description(row),
    '经办人 '+(row.actor??'系统'),'',
    '本期标价 '+formatUsd(d.totalCents??0),'可用抵扣 '+formatUsd(d.creditCents??0),
    '本期参考金额 '+formatUsd(d.dueCents??0),'结转余额 '+formatUsd(d.balanceCents??0),
    d.endsAt?'本期截止 '+time(d.endsAt):'','','仅供本机授权核对。无实际收款，不作为发票或付款凭证。']
  const link=document.createElement('a')
  link.download='会员授权明细-'+row.id+'.txt'
  link.href=URL.createObjectURL(new Blob(['\uFEFF'+lines.join('\r\n')],{type:'text/plain;charset=utf-8'}))
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),30000)
}
export default function History({data}:{data:SubscriptionDetails}){
  const [rows,setRows]=useState(data.events),[more,setMore]=useState(data.more),[busy,setBusy]=useState(false),[error,setError]=useState('')
  async function next() {
    if (busy || !more)return
    setBusy(true);setError('')
    try {
      const page=await teamRequest<SubscriptionDetails>('/api/subscription?before='+rows.at(-1)!.id)
      if(page.teamId!==data.teamId || page.revision!==data.revision || !page.manage)throw new Error('记录已更新，请刷新')
      setRows(prev=>[...prev,...page.events]);setMore(page.more)
    } catch(e){setError((e as Error).message)}
    finally{setBusy(false)}
  }
  return <section className="sub-history">
    {!rows.length&&<p>暂无变更。开通、续期和套餐调整都会记录在这里。</p>}
    {rows.map(row=><article key={row.id}>
      <span className="sub-history-icon"><WorkspaceIcon name={row.kind==='renew'?'history':'subscription'} size={18}/></span>
      <div><strong>{labels[row.kind]}</strong> <span>{description(row)}</span><small>{time(row.at)} · {row.actor??(row.kind==='renew'?'自动续期':'原经办人')} · #{row.id}</small></div>
      {row.detail.dueCents!==undefined&&<div className="sub-amount"><strong>{formatUsd(row.detail.dueCents)}</strong>
        <button type="button" onClick={()=>statement(data.name,row)}>下载明细</button></div>}
    </article>)}
    {error&&<p role="alert">{error}</p>}
    {more&&<button type="button" onClick={next} disabled={busy}>{busy?'正在读取…':'更早记录'}</button>}
    <p className="sub-note">金额仅作本机授权参考，未发生实际收款。</p>
  </section>
}
