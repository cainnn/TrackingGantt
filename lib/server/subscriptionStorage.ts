import type {PoolClient} from 'pg'
import {fitsStorage,storageLimit} from '../subscription'
import {InputError} from './teamApi'

// Count all stored file bytes, including archived projects, without fetching
// contents or disclosing the names of files in other users' projects.
export async function storedBytes(db:PoolClient,team:string) {
  const result=await db.query(`SELECT COALESCE(sum(octet_length(e.content)),0)::text AS bytes
    FROM workspace_entries e JOIN projects p ON p.id=e.project_id
    WHERE e.kind='file' AND p.team_id=$1`,[team])
  return Number(result.rows[0].bytes)
}
export async function checkUploadSpace(db:PoolClient,team:string,size:number) {
  // Serialize uploads across projects without taking a team row lock after
  // the project lock. A concurrent plan change waits for the license lock.
  await db.query("SELECT pg_advisory_xact_lock(hashtext('team-storage'),hashtext($1))",[team])
  const {rows:[row]}=await db.query(`SELECT s.plan,t.seat_limit,team_has_access(t.id) AS valid FROM team_subscriptions s
    JOIN teams t ON t.id=s.team_id WHERE t.id=$1 FOR SHARE OF s`,[team])
  if(!row?.valid)throw new InputError('请先恢复会员',402)
  const limit=storageLimit(row.plan,row.seat_limit)
  if(limit!==null && !fitsStorage(await storedBytes(db,team),size,limit)) {
    throw new InputError('工作区附件空间不足，请清理不需要的附件或联系所有者调整套餐。已有附件仍可下载。',413)
  }
}
