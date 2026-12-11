import {createHash,randomBytes} from 'node:crypto'
import type {PoolClient} from 'pg'

export const inviteDigest=(token:string)=>createHash('sha256').update(token).digest('hex')
export const emailAddress=(value:string)=>value.length<=254 && /^[^\s@<>",;:]+@[^\s@<>",;:]+\.[^\s@<>",;:]+$/u.test(value)
export async function issueInvite(db:PoolClient,team:string,project:string|null,email:string,role:string,access:string) {
  const token=randomBytes(32).toString('base64url')
  await db.query("UPDATE team_email_invites SET status='revoked' WHERE team_id=$1 AND project_id IS NOT DISTINCT FROM $2 AND email=$3 AND status='pending'",[team,project,email])
  const digest=inviteDigest(token)
  await db.query('INSERT INTO team_email_invites(team_id,project_id,email,account_role,access_mode,digest) VALUES($1,$2,$3,$4,$5,$6)',[team,project,email,role,access,digest])
  return {email,path:'/invite#'+token}
}
