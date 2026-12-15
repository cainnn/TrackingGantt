const {Pool}=require('pg');
const fs=require('node:fs');
const path=require('node:path');
const pool=new Pool({host:process.env.DB_HOST||'localhost',port:Number(process.env.DB_PORT||5432),database:process.env.DB_NAME||'gantt_app',user:process.env.DB_USER||'postgres',password:process.env.DB_PASSWORD||''});
(async()=>{try{for (const file of ['migrate-project-workspace.sql','migrate-workspace-team.sql','migrate-workspace-tenants.sql','migrate-workspace-with-project-templates.sql','migrate-workspace-unique-admin.sql','migrate-workspace-views.sql','migrate-team-directory.sql','migrate-status-versions.sql','migrate-project-rights.sql']) await pool.query(fs.readFileSync(path.join(__dirname,file),'utf8'));console.log('Project workspace migration complete')}finally{await pool.end()}})().catch(error=>{console.error(error);process.exitCode=1});
