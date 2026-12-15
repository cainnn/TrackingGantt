import type { PoolClient } from 'pg'
import type { BillingAction, Cycle, License, SubscriptionEvent } from '../subscription'
import { currentTerm, subscriptionSummary, isPlan } from '../subscription'
import pool from '../db'

export interface Period {
  team_id:string; name:string; plan:License; cycle:Cycle|null; revision:number
  now:Date; anchor_at:Date; period_start:Date; ends_at:Date|null; auto_renew:boolean
  total_cents:string; balance_cents:string; legacy_eligible:boolean; legacy_limit:number|null
  seat_limit:number|null
}
export function summary(row:Period) {
  return subscriptionSummary(row.plan,row.ends_at,row.auto_renew,row.now)
}
export function billing(row:Period) {
  return {cycle:row.cycle,periodStart:row.period_start.toISOString(),endsAt:row.ends_at?.toISOString()??null,
    totalCents:Number(row.total_cents),balanceCents:Number(row.balance_cents),
    legacyEligible:row.legacy_eligible,legacyLimit:row.legacy_limit}
}
export async function period(db:PoolClient,team:string,lock=false) {
  // Take the same first lock as invitations and seat changes; subsequent
  // queries see the latest reservations even after waiting for another writer.
  if (lock) await db.query('SELECT id FROM teams WHERE id=$1 FOR UPDATE',[team])
  const {rows:[row]}=await db.query<Period>(`SELECT s.*,t.name,t.seat_limit,statement_timestamp() AS now
    FROM team_subscriptions s JOIN teams t ON t.id=s.team_id WHERE s.team_id=$1 ${lock?'FOR UPDATE OF s':''}`,[team])
  if(!row) throw new Error('Missing workspace subscription')
  return row
}
export async function record(db:PoolClient,team:string,actor:string|null,kind:BillingAction,detail:SubscriptionEvent['detail']) {
  await db.query('INSERT INTO team_subscription_events(team_id,actor_id,kind,detail) VALUES($1,$2,$3,$4)',
    [team,actor,kind,detail])
}

// Local licenses have no payment gateway. Settle all elapsed periods once on
// first use, keeping the original renewal day even if a month has fewer days.
export async function settleRenewal(team:string) {
  const db=await pool.connect()
  try {
    await db.query('BEGIN')
    const row=await period(db,team,true)
    if (row.auto_renew && isPlan(row.plan) && row.cycle && row.ends_at && row.ends_at<=row.now && row.seat_limit) {
      const next=currentTerm(row.anchor_at,row.cycle,row.now)
      const previous=currentTerm(row.anchor_at,row.cycle,row.period_start)
      const periods=next.index-previous.index
      if (periods<1) throw new Error('Invalid renewal interval')
      const totalCents=Number(row.total_cents)*periods
      const creditCents=Number(row.balance_cents)
      const balanceCents=Math.max(0,creditCents-totalCents)
      await db.query(`UPDATE team_subscriptions SET period_start=$2,ends_at=$3,balance_cents=$4,revision=revision+1
        WHERE team_id=$1`,[team,next.start,next.end,balanceCents])
      await record(db,team,null,'renew',{plan:row.plan,cycle:row.cycle,
        seats:row.seat_limit,periods,totalCents,creditCents,balanceCents,dueCents:Math.max(0,totalCents-creditCents),
        endsAt:next.end.toISOString()})
      row.ends_at=next.end
    }
    await db.query('COMMIT')
    return summary(row)
  } catch(error) {
    await db.query('ROLLBACK').catch(()=>{})
    throw error
  } finally { db.release() }
}
