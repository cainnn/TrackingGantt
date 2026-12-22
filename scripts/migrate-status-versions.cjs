// Incremental, repeatable deployment. Existing schedule values are unchanged.
const { Pool } = require('pg')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')

async function migrate() {
  const { DB_HOST, DB_PORT, DB_USER, DB_NAME, DB_PASSWORD } = process.env
  if (!DB_NAME) throw new Error('DB_NAME is required for this migration')
  const pool = new Pool({ host: DB_HOST || 'localhost', port: Number(DB_PORT || 5432),
    user: DB_USER || 'postgres', database: DB_NAME, password: DB_PASSWORD || '' })
  try {
    await pool.query(readFileSync(join(__dirname, 'migrate-status-versions.sql'), 'utf8'))
    console.log('Status versions and retained dependency schedules ready')
  } finally { await pool.end() }
}

migrate().catch(error => { console.error(error.message); process.exitCode = 1 })
