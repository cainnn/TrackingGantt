const {Client}=require('pg')
const fs=require('node:fs')
const path=require('node:path')
const preserve=process.argv.includes('--preserve-accounts')
const dryRun=process.argv.includes('--dry-run')
const files=[
  'migrate-username-case-insensitive.sql',
  'migrate-project-progress-mode.sql','migrate-project-settings.sql',
  'migrate-project-workspace.sql','migrate-workspace-team.sql',
  'migrate-workspace-tenants.sql','migrate-workspace-with-project-templates.sql',
  ...preserve?[]:['migrate-workspace-unique-admin.sql'],
  'migrate-workspace-views.sql','migrate-team-directory.sql','migrate-team-mail-settings.sql',
  'migrate-status-versions.sql','migrate-project-rights.sql','migrate-team-workload.sql','migrate-team-subscriptions.sql',
  'migrate-team-pending.sql',
  'migrate-workspace-user-migrations.sql',
  'migrate-assigned-logins.sql',
  'migrate-project-view-logins.sql',
  'migrate-optional-assigned-passwords.sql',
  'migrate-shared-sheets.sql',
]

// The SQL files also run standalone. Keep the outer transaction here so that
// a failed table upgrade cannot leave half of the new authorization model live.
function inTransaction(file) {
  const sql=fs.readFileSync(path.join(__dirname,file),'utf8').trim()
  if(!/COMMIT;$/i.test(sql))return sql
  if(!/^BEGIN;$/mi.test(sql))throw new Error('Unpaired SQL transaction in '+file)
  return sql.replace(/^BEGIN;$/mi,'').replace(/COMMIT;$/i,'')
}
async function migrate(){
  if(process.argv.slice(2).some(v=>!['--dry-run','--preserve-accounts'].includes(v))) throw new Error('Unknown migration argument')
  const db=new Client({host:process.env.DB_HOST||'localhost',port:Number(process.env.DB_PORT||5432),
    database:process.env.DB_NAME||'gantt_app',user:process.env.DB_USER||'postgres',password:process.env.DB_PASSWORD||''})
  await db.connect()
  try{
    await db.query('BEGIN')
    await db.query("SET LOCAL lock_timeout='5s'")
    await db.query("SELECT pg_advisory_xact_lock(hashtext('gantt-team-upgrade'))")
    if(preserve){
      await db.query('LOCK TABLE users,projects,project_memberships IN SHARE ROW EXCLUSIVE MODE')
      await db.query(`CREATE TEMP TABLE original_accounts ON COMMIT DROP AS
        SELECT id,username,email,role,password_hash FROM users`)
      await db.query(`CREATE TEMP TABLE original_grants ON COMMIT DROP AS
        SELECT project_id,user_id FROM project_memberships`)
    }
    for(const file of files)await db.query(inTransaction(file))
    if(preserve){
      const mismatch=await db.query(`SELECT 1 FROM original_accounts a FULL JOIN users u USING(id)
        WHERE a.id IS NULL OR u.id IS NULL OR
          (a.username,a.email,a.role,a.password_hash) IS DISTINCT FROM (u.username,u.email,u.role,u.password_hash)
        UNION ALL SELECT 1 FROM original_grants o FULL JOIN project_memberships m USING(project_id,user_id)
        WHERE o.project_id IS NULL OR m.project_id IS NULL LIMIT 1`)
      if(mismatch.rowCount)throw new Error('Account or membership change detected, rolling back')
    }
    await db.query(dryRun?'ROLLBACK':'COMMIT')
    console.log('Project workspace migration '+(dryRun?'rehearsed and rolled back':'complete')+(preserve?' (accounts and memberships preserved)':''))
  }catch(error){
    await db.query('ROLLBACK').catch(()=>{})
    throw error
  }finally{await db.end()}
}
migrate().catch(error=>{console.error('Project workspace migration failed',error.code??'',error.message);process.exitCode=1})
