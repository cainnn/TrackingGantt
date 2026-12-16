import prices from './subscription-prices.json'

export const PLANS = ['core','advanced','business','enterprise'] as const
export type Plan = typeof PLANS[number]
export type License = Plan | 'trial' | 'legacy'
export type Cycle = 'monthly' | 'annual'
export const PLAN_NAMES:Record<License,string> = {
  core:'Core', advanced:'Advanced', business:'Business', enterprise:'Enterprise',
  trial:'全功能试用', legacy:'原有工作区',
}
export const CYCLE_NAMES:Record<Cycle,string> = {monthly:'月付', annual:'年付'}
export const MIN_PLAN = {
  overdue:'advanced', cascadeSort:'advanced', bulkEdit:'advanced', templates: 'advanced', customFields: 'advanced', exceptions: 'advanced', calendar: 'advanced',
  portfolio: 'business', reports: 'business', workload: 'business', time: 'business', budget:'business',
  personalCalendar:'business', conversion:'enterprise',
} as const
export type Benefit = keyof typeof MIN_PLAN
export const FEATURE_NAMES:Record<Benefit,string> = {
  overdue:'逾期任务', cascadeSort:'级联排序', bulkEdit:'批量修改任务', templates:'自定义模板', customFields:'自定义字段', exceptions:'例外工作日', calendar:'日历视图',
  portfolio:'项目组合', reports:'报告', workload:'工作负载', time:'工时记录', budget:'预算',
  personalCalendar:'成员工作日历', conversion:'虚拟资源转为成员',
}
export interface SubscriptionSummary {
  plan: License
  endsAt: string | null
  autoRenew: boolean
  expired: boolean
  daysLeft: number | null
}
export function isPlan(value:unknown):value is Plan {
  return typeof value === 'string' && PLANS.some(p=>p===value)
}
export function includesBenefit(plan:License|undefined, benefit:Benefit) {
  return plan==='trial' || plan==='legacy' || (isPlan(plan) && PLANS.indexOf(plan)>=PLANS.indexOf(MIN_PLAN[benefit]))
}
export function benefitMessage(benefit:Benefit) {
  return `${FEATURE_NAMES[benefit]}需要 ${PLAN_NAMES[MIN_PLAN[benefit]]} 或更高版本，请联系工作区所有者`
}
export function managesSubscription(user:{role:string;teamRole?:string;shareProjectId?:string}) {
  return !user.shareProjectId && (user.role==='administrator' || user.teamRole==='owner')
}
export interface Selection {plan:Plan; cycle:Cycle; seats:number}
export const SEAT_MAX=1000000
export const VOLUME_FROM=prices.volumeSeats
export function minimumSeats(plan:Plan,cycle:Cycle,used:number) {
  if (plan!=='enterprise' && cycle==='annual' && used<=1) return 1
  return Math.max(5,Math.ceil(used/5)*5)
}
export function validateSelection(plan:unknown,cycle:unknown,seats:unknown,used:number):Selection {
  if (!isPlan(plan) || (cycle!=='monthly' && cycle!=='annual')) throw new Error('请选择有效套餐和周期')
  if (cycle==='monthly' && plan==='enterprise') throw new Error('Enterprise 仅支持年付')
  if (typeof seats!=='number' || !Number.isSafeInteger(seats) || seats<1 || seats>SEAT_MAX) throw new Error('席位数量无效')
  if (seats!==minimumSeats(plan,cycle,seats)) throw new Error('团队按 5 席递增，前三档年付可选 1 席')
  if (seats<used) throw new Error(`已用及邀请预留共 ${used} 席，不能减少至 ${seats} 席`)
  return {plan,cycle,seats}
}
export function rate(selection:Selection) {
  const tier=prices.rates[selection.plan]
  const unitCents=selection.cycle==='monthly' ? tier.monthly :
    selection.seats>=prices.volumeSeats ? tier.annualVolume : tier.annual
  if (!unitCents || !Number.isSafeInteger(unitCents)) throw new Error('该套餐暂不支持此计费周期')
  return {unitCents,totalCents:unitCents*selection.seats*(selection.cycle==='annual'?12:1)}
}
export function formatUsd(cents:number) {
  return new Intl.NumberFormat('en-US',{style:'currency',currency:prices.currency,minimumFractionDigits:cents%100?2:0}).format(cents/100)
}

// Always calculate against the original UTC date, so Jan 31 -> Feb 28 -> Mar 31.
export function anniversary(anchor:Date,cycle:Cycle,periods:number) {
  const date=new Date(anchor)
  const month=date.getUTCMonth()+periods*(cycle==='annual'?12:1)
  date.setUTCMonth(month,1)
  const end=new Date(date)
  end.setUTCMonth(date.getUTCMonth()+1,0)
  date.setUTCDate(Math.min(anchor.getUTCDate(),end.getUTCDate()))
  return date
}
export function currentTerm(anchor:Date,cycle:Cycle,now:Date) {
  const months=(now.getUTCFullYear()-anchor.getUTCFullYear())*12+now.getUTCMonth()-anchor.getUTCMonth()
  let index=Math.max(0,cycle==='annual' ? Math.floor(months/12) : months)
  if (index>0 && anniversary(anchor,cycle,index)>now) index--
  return {index,start:anniversary(anchor,cycle,index),end:anniversary(anchor,cycle,index+1)}
}
export function subscriptionSummary(plan:License,endsAt:Date|null,autoRenew:boolean,now:Date):SubscriptionSummary {
  const daysLeft=endsAt ? Math.max(0,Math.ceil((endsAt.getTime()-now.getTime())/86400000)) : null
  return {plan,endsAt:endsAt?.toISOString()??null,autoRenew,expired:!autoRenew && daysLeft===0,daysLeft}
}
export interface CreditSource {
  periodStart:string
  endsAt:string|null
  totalCents:number
  balanceCents:number
}
export function estimate(selection:Selection,current:CreditSource,now:Date) {
  const price=rate(selection)
  const start=Date.parse(current.periodStart)
  const end=current.endsAt?Date.parse(current.endsAt):0
  const unused=end>start?Math.max(0,Math.min(1,(end-now.getTime())/(end-start))):0
  const creditCents=Math.round(current.totalCents*unused)+current.balanceCents
  return {...price,creditCents,dueCents:Math.max(0,price.totalCents-creditCents),
    balanceCents:Math.max(0,creditCents-price.totalCents)}
}
export interface PendingChange extends Selection {
  id:string
  autoRenew:boolean
  totalCents:number
  requestedAt:string
  requester:string|null
}
export type BillingAction = 'apply'|'withdraw'|'decline'|'activate'|'enable'|'cancel'|'renew'|'restore'
export interface SubscriptionEvent {
  id:string
  at:string
  actor:string|null
  kind:BillingAction
  detail:Partial<Selection & ReturnType<typeof estimate>> & {
    requestId?:string; autoRenew?:boolean; note?:string; endsAt?:string; periods?:number; previous?:License
  }
}
export interface SubscriptionDetails {
  teamId:string
  name:string
  now:string
  summary:SubscriptionSummary
  manage:boolean
  administrator:boolean
  revision:number
  seats:{active:number;reserved:number;seat_limit:number|null}
  virtual:number
  storage:{used:number;limit:number|null}|null
  billing:(CreditSource & {cycle:Cycle|null;legacyEligible:boolean;legacyLimit:number|null})|null
  pending:PendingChange|null
  events:SubscriptionEvent[]
  more:boolean
  queue:{teamId:string;name:string;plan:Plan;seats:number;requestedAt:string}[]
}
export function routeBenefit(path:string):Benefit|undefined {
  if(/^\/api\/project-templates(?:\/|$)/.test(path))return 'templates'
  if(/^\/api\/portfolios(?:\/|$)/.test(path))return 'portfolio'
}
export function storageLimit(plan:License,seats:number|null) {
  if(plan==='trial'||plan==='legacy'||plan==='enterprise')return null
  return (seats??0)*prices.storageBytesPerSeat
}
export function fitsStorage(used:number,incoming:number,limit:number|null) {
  return limit===null || used+incoming<=limit
}
export function bytesLabel(size:number) {
  if(size<1000)return size+' B'
  const unit=size>=1e12?4:size>=1e9?3:size>=1e6?2:1
  return Number((size/1000**unit).toFixed(2))+' '+['B','KB','MB','GB','TB'][unit]
}
