import type { NextRequest } from 'next/server'
import type { PoolClient } from 'pg'
import { body, id, InputError, label, teamApi } from '@/lib/server/teamApi'
import { billing, period, record, summary, type Period } from '@/lib/server/subscriptionStore'
import { storedBytes } from '@/lib/server/subscriptionStorage'
import { storageLimit, anniversary, estimate, isPlan, managesSubscription, rate, validateSelection,
  type PendingChange, type Selection, type SubscriptionDetails } from '@/lib/subscription'

async function seats(db:PoolClient,team:string):Promise<SubscriptionDetails['seats']> {
  return (await db.query('SELECT * FROM team_seats($1)',[team])).rows[0]
}
async function pending(db:PoolClient,team:string):Promise<PendingChange|null> {
  return (await db.query(`SELECT r.id,r.plan,r.cycle,r.seats,r.auto_renew AS "autoRenew",r.total_cents::float8 AS "totalCents",
    r.requested_at AS "requestedAt",u.username AS requester FROM team_subscription_requests r
    LEFT JOIN users u ON u.id=r.requested_by WHERE r.team_id=$1 AND r.state='pending'`,[team])).rows[0]??null
}
export function GET(req:NextRequest) {
  return teamApi(req,async(db,user):Promise<SubscriptionDetails>=>{
    const team=id(user.teamId), manage=managesSubscription(user), administrator=user.role==='administrator'
    const row=await period(db,team)
    const before=req.nextUrl.searchParams.get('before')
    if(before!==null && !/^[1-9][0-9]{0,17}$/.test(before)) throw new InputError('无效记录位置')
    const events=manage?(await db.query(`SELECT e.id::text AS id,e.kind,e.detail,e.happened_at AS at,u.username AS actor
      FROM team_subscription_events e LEFT JOIN users u ON u.id=e.actor_id
      WHERE e.team_id=$1 AND ($2::bigint IS NULL OR e.id<$2) ORDER BY e.id DESC LIMIT 21`,[team,before])).rows:[]
    const queue=administrator?(await db.query(`SELECT r.team_id AS "teamId",t.name,r.plan,r.seats,r.requested_at AS "requestedAt"
      FROM team_subscription_requests r JOIN teams t ON r.team_id=t.id WHERE r.state='pending' ORDER BY r.requested_at,r.id`)).rows:[]
    return {teamId:team,name:row.name,now:row.now.toISOString(),summary:summary(row),manage,administrator,
      revision:row.revision,seats:await seats(db,team),billing:manage?billing(row):null,
      storage:manage?{used:await storedBytes(db,team),limit:storageLimit(row.plan,row.seat_limit)}:null,
      virtual:(await db.query('SELECT count(*)::int AS n FROM team_resources WHERE team_id=$1',[team])).rows[0].n,
      pending:manage?await pending(db,team):null,events:events.slice(0,20),more:events.length>20,queue}
  })
}

function selection(data:Record<string,unknown>,used:number):Selection {
  if(typeof data.seats==='number' && data.seats<used) throw new InputError(`已用及预留共 ${used} 席，请先调整成员或选择更多席位`,409)
  try {return validateSelection(data.plan,data.cycle,data.seats,used)}
  catch(e) {throw new InputError((e as Error).message)}
}
function unchanged(row:Period,choice:Selection,autoRenew:boolean) {
  return !summary(row).expired && row.plan===choice.plan && row.cycle===choice.cycle &&
    row.seat_limit===choice.seats && row.auto_renew===autoRenew
}
async function finish(db:PoolClient,team:string,actor:string,requestId:string,state:'approved'|'withdrawn'|'declined',note='') {
  const changed=await db.query(`UPDATE team_subscription_requests SET state=$3,decided_at=now(),decided_by=$4,decision_note=$5
    WHERE id=$1 AND team_id=$2 AND state='pending'`,[requestId,team,state,actor,note])
  if(!changed.rowCount)throw new InputError('申请已处理，请刷新',409)
}

export function POST(req:NextRequest) {
  return teamApi(req,async(db,user)=>{
    if(!managesSubscription(user))throw new InputError('仅工作区所有者可管理会员',403)
    const data=await body(req)
    const {action}=data
    const team=id(user.teamId), actor=user.userId
    if (id(data.teamId)!==team) throw new InputError('请先切换到所选工作区',403)
    if (!['apply','activate','approve','decline','withdraw','renewal','restore'].includes(action)) throw new InputError('无效会员操作')
    if (['activate','approve','decline','restore'].includes(action) && user.role!=='administrator') {
      throw new InputError('仅系统管理员可开通或审批会员',403)
    }
    const row=await period(db,team,true)
    if (row.revision!==data.revision) throw new InputError('会员状态已变更，请刷新后重试',409)
    const request=await pending(db,team)
    const reviewing=['approve','decline','withdraw'].includes(action)
    if (reviewing && (!request || data.requestId!==request.id)) throw new InputError('该申请不存在或已处理',409)
    if (request && !reviewing && action!=='renewal') throw new InputError('请先处理待审批的申请',409)
    const count=await seats(db,team), used=count.active+count.reserved

    if ((action==='withdraw'||action==='decline') && request) {
      const note=action==='decline'?label(data.note,300):''
      await finish(db,team,actor,request.id,action==='withdraw'?'withdrawn':'declined',note)
      await record(db,team,actor,action,{requestId:request.id,plan:request.plan,cycle:request.cycle,seats:request.seats,note})
    } else if(action==='renewal') {
      if(!isPlan(row.plan) || summary(row).expired || typeof data.autoRenew!=='boolean' || data.autoRenew===row.auto_renew) {
        throw new InputError('仅能更改有效套餐的续期设置',409)
      }
      await db.query('UPDATE team_subscriptions SET auto_renew=$2 WHERE team_id=$1',[team,data.autoRenew])
      await record(db,team,actor,data.autoRenew?'enable':'cancel',{plan:row.plan,endsAt:row.ends_at!.toISOString()})
    } else if(action==='restore') {
      if (!row.legacy_eligible || row.plan==='legacy') throw new InputError('此工作区不能恢复原有授权',403)
      if(row.legacy_limit!==null && used>row.legacy_limit) throw new InputError('占用席位超过原有上限，请先调整成员',409)
      await db.query('UPDATE teams SET seat_limit=$2 WHERE id=$1',[team,row.legacy_limit])
      await db.query(`UPDATE team_subscriptions SET plan='legacy',cycle=NULL,anchor_at=now(),period_start=now(),
        ends_at=NULL,auto_renew=false,total_cents=0,balance_cents=0 WHERE team_id=$1`,[team])
      await record(db,team,actor,'restore',{previous:row.plan})
    } else {
      // Recheck the current price and seat usage under the lock at approval.
      const input=action==='approve'?request:data
      const choice=selection(input,used)
      const autoRenew=input.autoRenew
      if(typeof autoRenew!=='boolean')throw new InputError('请选择是否自动续期')
      const price=rate(choice)
      if(input.totalCents!==price.totalCents)throw new InputError('报价已更新，请刷新并重新申请',409)
      if(unchanged(row,choice,autoRenew))throw new InputError('当前套餐和席位未变化',409)
      if(!summary(row).expired && row.plan===choice.plan && row.cycle===choice.cycle && row.seat_limit===choice.seats) {
        throw new InputError('请使用自动续期设置',409)
      }
      if (action==='apply') {
        const {rows:[created]}=await db.query(`INSERT INTO team_subscription_requests
          (team_id,plan,cycle,seats,auto_renew,total_cents,requested_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [team,choice.plan,choice.cycle,choice.seats,autoRenew,price.totalCents,actor])
        await record(db,team,actor,'apply',{...choice,...price,autoRenew,requestId:created.id})
      } else {
        if (action!=='activate' && action!=='approve')throw new InputError('操作无效')
        const quote=estimate(choice,billing(row),row.now)
        const end=anniversary(row.now,choice.cycle,1)
        await db.query(`UPDATE team_subscriptions SET plan=$2,cycle=$3,anchor_at=$4,period_start=$4,ends_at=$5,
          auto_renew=$6,total_cents=$7,balance_cents=$8,legacy_limit=CASE WHEN plan='legacy' THEN $9 ELSE legacy_limit END
          WHERE team_id=$1`,[team,choice.plan,choice.cycle,row.now,end,autoRenew,quote.totalCents,quote.balanceCents,row.seat_limit])
        await db.query('UPDATE teams SET seat_limit=$2 WHERE id=$1',[team,choice.seats])
        if(request)await finish(db,team,actor,request.id,'approved')
        await record(db,team,actor,'activate',{...choice,...quote,autoRenew,requestId:request?.id,
          previous:row.plan,endsAt:end.toISOString()})
      }
    }
    await db.query('UPDATE team_subscriptions SET revision=revision+1 WHERE team_id=$1',[team])
    return {revision:row.revision+1}
  })
}
