'use client'
import {useState} from 'react'
import WorkspaceIcon from '../WorkspaceIcon'
import {PLANS,PLAN_NAMES,rate,formatUsd,minimumSeats,SEAT_MAX,VOLUME_FROM,storageLimit,bytesLabel,MIN_PLAN,FEATURE_NAMES,includesBenefit,
  type Benefit,type Plan,type Cycle,type Selection,type SubscriptionDetails} from '@/lib/subscription'

const intros:Record<Plan,string>={
  core:'制定计划和分配任务', advanced:'管理复杂排期和项目标准', business:'统筹多个项目的人力与成本', enterprise:'衔接外部资源与内部团队',
}
const features:Record<Plan,string[]>={
  core:['甘特图、看板与任务列表','任务依赖与自动调度','虚拟资源不限数量','项目分享与评论'],
  advanced:['自定义字段与团队模板','级联排序与批量修改','日历视图','工作日例外设置'],
  business:['跨项目工作负载','项目组合与报告','工时记录与预算','成员工作日历'],
  enterprise:['附件空间不限','虚拟资源转为真实成员','保留转换前的任务与工时','沿用项目权限范围'],
}
export function BenefitTable({plan}:{plan:Plan|null}) {
  return <details className="sub-compare"><summary>对比全部套餐权益</summary>
    <div><table><thead><tr><th>功能</th>{PLANS.map(p=><th key={p} data-selected={p===plan}>{PLAN_NAMES[p]}</th>)}</tr></thead>
      <tbody><tr><th scope="row">附件空间</th>{PLANS.map(p=>{
          const limit=storageLimit(p,1)
          return <td key={p} data-selected={p===plan}>{limit===null?'不限':'每席 '+bytesLabel(limit)}</td>
        })}</tr>
        <tr><th scope="row">任务、依赖、虚拟资源</th>{PLANS.map(p=><td key={p} aria-label="包含" data-selected={p===plan}><WorkspaceIcon name="check" size={17}/></td>)}</tr>
        {(Object.keys(MIN_PLAN) as Benefit[]).map(key=><tr key={key}><th scope="row">{FEATURE_NAMES[key]}</th>{PLANS.map(p=>
          <td data-selected={p===plan} key={p} aria-label={includesBenefit(p,key)?'包含':'未包含'}>{includesBenefit(p,key)?<WorkspaceIcon name="check" size={17}/>:'—'}</td>)}</tr>)}
      </tbody></table></div></details>
}

export default function Plans({data,choose}:{data:SubscriptionDetails;choose:(s:Selection)=>void}) {
  const {seats:count,summary,billing,manage,pending}=data
  const used=count.active+count.reserved
  const [cycle,setCycle]=useState<Cycle>(billing?.cycle??'annual')
  const [input,setInput]=useState(String(minimumSeats('core',billing?.cycle??'annual',Math.max(used,count.seat_limit??0))))
  const min=minimumSeats('core',cycle,used)
  const requested=Number(input)
  const valid=Number.isSafeInteger(requested)&&requested>=min&&requested<=SEAT_MAX&&minimumSeats('core',cycle,requested)===requested
  const seats=valid?requested:min
  function selectCycle(c:Cycle) {
    setCycle(c)
    setInput(String(minimumSeats('core',c,Math.max(used,seats))))
  }
  const volume=cycle==='annual' && seats>=VOLUME_FROM
  return <>
    <div className="sub-controls">
      <div className="sub-cycle" role="group" aria-label="计费周期">
        <button aria-pressed={cycle==='monthly'} onClick={()=>selectCycle('monthly')}>月付</button>
        <button aria-pressed={cycle==='annual'} onClick={()=>selectCycle('annual')}>年付</button>
      </div>
      <div className="sub-stepper"><label htmlFor="sub-seats">团队席位</label>
        <button aria-label="减少席位" disabled={valid&&seats<=min} onClick={()=>setInput(String(valid?Math.max(min,seats-5):min))}>−</button>
        <input id="sub-seats" type="text" inputMode="numeric" pattern="[0-9]*" maxLength={7} value={input} aria-invalid={!valid}
          aria-describedby="sub-seat-hint" onChange={e=>{if(/^\d*$/.test(e.target.value))setInput(e.target.value)}}/>
        <button aria-label="增加席位" disabled={valid&&seats>=SEAT_MAX} onClick={()=>setInput(String(valid?(seats===1?5:seats+5):min))}>＋</button>
      </div>
      <span id="sub-seat-hint" className={!valid?'sub-warning':''} aria-live="polite">{!valid?`至少 ${min} 席，团队按 5 席递增`:
        cycle==='monthly'?'月付按 5 席递增':volume?'已享年付人数折扣':(min===1?'支持单人，':'')+'年付满 '+VOLUME_FROM+' 席有折扣'}</span>
    </div>
    <div className="sub-plans">{PLANS.map((plan,i)=>{
      const annualOnly=plan==='enterprise' && cycle==='monthly'
      const option:Selection={plan,cycle:annualOnly?'annual':cycle,seats:minimumSeats(plan,cycle,seats)}
      const cost=rate(option)
      const current=summary.plan===plan&&!summary.expired
      const same=current&&option.seats===count.seat_limit&&billing?.cycle===cycle
      const action=annualOnly?'切换到年付':same?'当前套餐':pending?'待审批':current?'调整套餐':(summary.expired?'重新开通':data.administrator?'选择套餐':'申请开通')
      return <article key={plan} className="sub-plan" data-plan={plan} data-current={current}>
        <div className="sub-plan-title"><h3>{PLAN_NAMES[plan]}</h3>{current?<span>当前</span>:plan==='business'&&<span>跨项目</span>}</div>
        <p>{intros[plan]}</p>
        <div className="sub-price"><strong>{formatUsd(cost.unitCents)}</strong> / 人 / 月</div>
        <p className="sub-total">{!valid?'请调整席位数':annualOnly?'仅年付，至少 5 席':`${option.seats} 席 · 每${cycle==='annual'?'年':'月'} ${formatUsd(cost.totalCents)}`}</p>
        {manage&&<button type="button" className="sub-choose" disabled={!valid||(!annualOnly&&(same||!!pending))}
          onClick={()=>annualOnly?selectCycle('annual'):choose(option)} aria-label={action+' '+PLAN_NAMES[plan]}>{action}</button>}
        <h4>{i?'包含 '+PLAN_NAMES[PLANS[i-1]]+' 全部功能':'基础协作'}</h4>
        <ul>{features[plan].map(f=><li key={f}><WorkspaceIcon name="check" size={15}/>{f}</li>)}</ul>
      </article>
    })}</div>
    <p className="sub-note">以上为本机参考价，单位为美元。开通和续期只变更工作区授权，不扣款。虚拟资源不占席位，邀请同一邮箱仅预留一席。</p>
    <BenefitTable plan={PLANS.find(p=>p===summary.plan)??null}/>
  </>
}
