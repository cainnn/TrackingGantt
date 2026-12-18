const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

const DB_HOST = process.env.DB_HOST || 'localhost';
const DB_PORT = Number(process.env.DB_PORT || 5432);
const DB_NAME = process.env.DB_NAME || 'gantt_app';
const DB_USER = process.env.DB_USER || 'postgres';
const DB_PASSWORD = process.env.DB_PASSWORD || process.env.DB_PASSWORD || '';

const pool = new Pool({
  host: DB_HOST,
  port: DB_PORT,
  database: DB_NAME,
  user: DB_USER,
  password: DB_PASSWORD,
});

async function ensureDatabaseExists() {
  const adminPool = new Pool({
    host: DB_HOST,
    port: DB_PORT,
    database: 'postgres',
    user: DB_USER,
    password: DB_PASSWORD,
  });

  const client = await adminPool.connect();
  try {
    const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [DB_NAME]);
    if (exists.rows.length > 0) return;

    console.log(`数据库不存在，正在创建：${DB_NAME} ...`);
    await client.query(`CREATE DATABASE ${DB_NAME}`);
    console.log('✓ 数据库已创建');
  } finally {
    client.release();
    await adminPool.end();
  }
}

async function initDatabase() {
  let client;
  try {
    console.log('正在初始化数据库...');
    await ensureDatabaseExists();
    client = await pool.connect();
    console.log('✓ 已连接到数据库');

    // 读取SQL文件
    const sqlFile = path.join(__dirname, 'init-db.sql');
    const sql = fs.readFileSync(sqlFile, 'utf8');

    // 执行SQL
    console.log('正在执行SQL脚本...');
    await client.query(sql);
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-username-case-insensitive.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-project-memberships.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-project-progress-mode.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-project-settings.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-project-granularity.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-project-planning-status.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-task-custom-fields.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-project-view-preferences.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-project-start-from-tasks.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-status-date-precision.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-plan-baseline.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-status-versions.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-project-workspace.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-workspace-team.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-workspace-tenants.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-workspace-with-project-templates.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-workspace-unique-admin.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-workspace-views.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-team-directory.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-team-mail-settings.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-project-rights.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-team-workload.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-team-subscriptions.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-team-pending.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-workspace-user-migrations.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-assigned-logins.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-project-view-logins.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-optional-assigned-passwords.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'migrate-shared-sheets.sql'), 'utf8'));
    console.log('✓ 数据库初始化完成');

    // 显示测试数据
    const result = await client.query(`
      SELECT
        'Users' AS type, COUNT(*) AS count FROM users
      UNION ALL
      SELECT 'Projects', COUNT(*) FROM projects
      UNION ALL
      SELECT 'Tasks', COUNT(*) FROM tasks WHERE is_deleted = false
      UNION ALL
      SELECT 'Dependencies', COUNT(*) FROM dependencies
    `);

    console.log('\n数据统计：');
    result.rows.forEach(row => {
      console.log(`  ${row.type}: ${row.count}`);
    });

    // 显示测试账号信息
    const users = await client.query('SELECT username FROM users ORDER BY username LIMIT 1');
    if (users.rows.length > 0) {
      console.log(`\n测试账号：`);
      console.log('  超级管理员: admin');
      console.log(`  预置管理员: adminqu 等账号，密码均为 用户名 + 123`);
      console.log(`  只读账号: view / view123`);
      console.log(`  \n提示：也可以访问 http://localhost:3000/register 注册新账号`);
    }

  } catch (err) {
    console.error('数据库初始化失败：', err.message);
    process.exitCode = 1;
  } finally {
    client?.release();
    await pool.end();
  }
}

initDatabase();
