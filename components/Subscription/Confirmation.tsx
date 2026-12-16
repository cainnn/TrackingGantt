'use client'
import {useEffect,useRef,useState} from 'react'
import {storageLimit,CYCLE_NAMES,PLAN_NAMES,anniversary,estimate,formatUsd,isPlan,PLANS,
  type Selection,type SubscriptionDetails} from '@/lib/subscription'
import WorkspaceIcon from '../WorkspaceIcon'

export type Review={action:'apply'|'activate';choice:Selection}|{action:'approve'|'decline'|'withdraw'|'renewal'|'restore'}
export function time(iso:string|null,short=false) {
  if(!iso)return '长期有效'
  return new Intl.DateTimeFormat('zh-CN',short?{year:'numeric',month:'2-digit',day:'2-digit'}:
    {year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(iso))
}
export default function Confirmation({data,review,submit,cancel,busy,error}:{
  data:SubscriptionDetails;review:Review;submit:(request:Record<string,unknown>)=>void;cancel:()=>void;busy:boolean;error:string
}) {
  const ref=useRef<HTMLDialogElement>(null)
  const [autoRenew,setAuto]=useState(data.billing?.cycle?data.summary.autoRenew:true)
  const [note,setNote]=useState('')
  useEffect(()=>{const dialog=ref.current!;dialog.showModal();return()=>dialog.close()},[])
  const {summary,billing,pending}=data
  const {action}=review
  const title={apply:'提交开通申请',activate:'确认开通',approve:'批准并开通',decline:'退回申请',
    withdraw:'撤回申请',renewal:summary.autoRenew?'取消自动续期':'开启自动续期',restore:'恢复原有授权'}[action]
  const choice='choice' in review?review.choice:action==='approve'?pending:null
  const when=new Date(data.now)
  const quote=choice&&billing?estimate(choice,billing,when):null
  const lower=choice&&isPlan(summary.plan)&&PLANS.indexOf(choice.plan)<PLANS.indexOf(summary.plan)
  const limit=choice?storageLimit(choice.plan,choice.seats):null
  const nextAuto=action==='approve'?pending?.autoRenew:autoRenew
  const critical=['restore','decline','withdraw'].includes(action)||action==='renewal'&&summary.autoRenew
  const over=choice&&choice.seats<data.seats.active+data.seats.reserved
  return <dialog ref={ref} aria-labelledby="sub-confirm-title" className="sub-dialog" onCancel={e=>{e.preventDefault();if(!busy)cancel()}}>
    <form onSubmit={e=>{e.preventDefault()
      if(busy||over)return
      const request={action,...(pending&&{requestId:pending.id}),...('choice' in review&&{...review.choice,autoRenew,totalCents:quote?.totalCents}),
        ...(action==='decline'&&{note:note.trim()}),...(action==='renewal'&&{autoRenew:!summary.autoRenew})}
      submit(request)
    }}>
      <header><h2 id="sub-confirm-title">{title}</h2><button type="button" aria-label="关闭确认" disabled={busy} onClick={cancel}><WorkspaceIcon name="close" size={18}/></button></header>
      <div className="sub-dialog-body">
        <p className="sub-dialog-team">{data.name}</p>
        {choice&&quote&&<>
          <h3>{PLAN_NAMES[choice.plan]} · {choice.seats} 席 · {CYCLE_NAMES[choice.cycle]}</h3>
          <dl>
            <div><dt>{formatUsd(quote.unitCents)} × {choice.seats} 席 × {choice.cycle==='annual'?12:1} 个月</dt><dd>{formatUsd(quote.totalCents)}</dd></div>
            {quote.creditCents>0&&<div><dt>未用时长及余额抵扣</dt><dd>−{formatUsd(Math.min(quote.totalCents,quote.creditCents))}</dd></div>}
            <div className="sub-due"><dt>本期参考金额</dt><dd>{formatUsd(quote.dueCents)}</dd></div>
            {quote.balanceCents>0&&<div><dt>结转下期</dt><dd>{formatUsd(quote.balanceCents)}</dd></div>}
            <div><dt>{nextAuto?'预计续期':'预计到期'}</dt><dd>{time(anniversary(when,choice.cycle,1).toISOString(),true)}</dd></div>
          </dl>
          {action==='approve'?<p>申请人选择了{nextAuto?'自动续期':'到期停止'}。</p>:
            <label className="sub-auto"><input type="checkbox" checked={autoRenew} onChange={e=>setAuto(e.target.checked)}/>到期自动续期</label>}
          {summary.plan==='legacy'&&<p className="sub-warning">开通后，当前长期授权将切换为有期限的套餐。系统管理员可恢复原有授权。</p>}
          {summary.plan==='trial'&&!summary.expired&&<p>开通后将结束试用，按所选套餐提供功能。</p>}
          {lower&&<p className="sub-warning">降档后超出套餐的功能会暂停使用，原有数据保留。</p>}
          {limit!==null&&data.storage&&data.storage.used>=limit&&<p className="sub-warning">已有文件达到所选空间上限。仍可下载，释放空间后才能继续上传。</p>}
          {over&&<p role="alert">当前已占用 {data.seats.active+data.seats.reserved} 席，超过申请数。请退回并调整席位。</p>}
          <p className="sub-note">{action==='apply'?'系统管理员批准后生效。':'确认后立即生效。'}抵扣按生效时间计算，只更新本地授权，不会扣款。</p>
        </>}
        {action==='decline'&&<label>退回原因<textarea autoFocus required maxLength={300} placeholder="说明需要调整的内容" value={note} onChange={e=>setNote(e.target.value)}/></label>}
        {action==='withdraw'&&<p>撤回后可以重新选择套餐和席位，当前授权不变。</p>}
        {action==='renewal'&&<p>{summary.autoRenew?`本期仍可使用至 ${time(summary.endsAt)}。到期后项目和分享链接会暂停，重新开通后可继续使用。`:
          `下次本地续期时间为 ${time(summary.endsAt)}，届时延续当前套餐和席位，不会扣款。`}</p>}
        {action==='restore'&&<p>恢复全部功能及原有席位上限（{billing?.legacyLimit??'不限'}），停止当前套餐和自动续期，清零模拟余额。项目和成员将保留。</p>}
        {error&&<p role="alert">{error}</p>}
      </div>
      <footer><button type="button" onClick={cancel} disabled={busy}>取消</button><button className={critical?'sub-danger':'sub-primary'} type="submit" disabled={busy||!!over||action==='decline'&&!note.trim()}>{busy?'正在提交…':title}</button></footer>
    </form>
  </dialog>
}
