-- Gantt App 数据库初始化脚本
-- PostgreSQL 18

-- uuid 生成函数 gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 创建更新时间触发器函数
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 用户表
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username VARCHAR(50) UNIQUE NOT NULL,
  email VARCHAR(255) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role VARCHAR(20) NOT NULL DEFAULT 'admin',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 登录日志表
CREATE TABLE IF NOT EXISTS login_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ip VARCHAR(45),
  user_agent TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_login_logs_user_id ON login_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_login_logs_created_at ON login_logs(created_at);

-- 项目表
CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  start_date DATE,
  end_date DATE,
  status_date TIMESTAMP,
  time_granularity VARCHAR(10) NOT NULL DEFAULT 'day' CHECK (time_granularity IN ('day','hour')),
  project_settings JSONB,
  archived_at TIMESTAMPTZ(3),
  progress_mode TEXT NOT NULL DEFAULT 'auto' CHECK (progress_mode IN ('auto', 'manual')),
  planning_status VARCHAR(10) NOT NULL DEFAULT 'draft' CHECK (planning_status IN ('draft', 'stable')),
  custom_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 任务表
CREATE TABLE IF NOT EXISTS tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id UUID REFERENCES tasks(id) ON DELETE CASCADE,
  task_code VARCHAR(50),
  name VARCHAR(255) NOT NULL,
  assignee VARCHAR(100),
  start_date TIMESTAMP,
  end_date TIMESTAMP,
  original_start_date TIMESTAMP,
  original_end_date TIMESTAMP,
  duration INTEGER,
  duration_unit VARCHAR(20) DEFAULT 'day',
  percent_done INTEGER DEFAULT 0,
  is_milestone BOOLEAN DEFAULT false,
  auto_schedule BOOLEAN DEFAULT true,
  constraint_type VARCHAR(40) DEFAULT 'asap',
  constraint_date TIMESTAMP,
  deadline TIMESTAMP,
  status VARCHAR(20),
  note TEXT,
  custom_values JSONB NOT NULL DEFAULT '{}'::jsonb,
  order_index INTEGER DEFAULT 0,
  rollup BOOLEAN DEFAULT false,
  inactive BOOLEAN DEFAULT false,
  project_boundary VARCHAR(20) DEFAULT 'ask',
  is_deleted BOOLEAN DEFAULT false,
  deleted_at TIMESTAMP,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- 依赖关系表
CREATE TABLE IF NOT EXISTS dependencies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  from_task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  to_task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  type INTEGER NOT NULL DEFAULT 2, -- 0=SS,1=SF,2=FS,3=FF
  lag INTEGER DEFAULT 0,
  active BOOLEAN DEFAULT true,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(from_task_id, to_task_id)
);

-- 任务生命周期表
CREATE TABLE IF NOT EXISTS task_lifecycle (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  task_code VARCHAR(50),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  event_type VARCHAR(50) NOT NULL, -- created, updated, deleted, moved
  field_name VARCHAR(100),
  old_value TEXT,
  new_value TEXT,
  description TEXT,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE task_lifecycle ADD COLUMN IF NOT EXISTS reason TEXT;

-- 版本管理表（双轨制：工作版本 + 冻结快照）
CREATE TABLE IF NOT EXISTS project_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL,
  name VARCHAR(100) NOT NULL DEFAULT '',
  description TEXT,
  snapshot JSONB NOT NULL,
  changes JSONB,
  status_date TIMESTAMP,
  is_autosave BOOLEAN DEFAULT false,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(project_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_project_versions_project_id ON project_versions(project_id);

-- 一小时免登录项目分享链接（仅保存短码哈希，避免数据库泄露可直接使用的链接）
CREATE TABLE IF NOT EXISTS project_share_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  token_hash CHAR(64) UNIQUE NOT NULL,
  created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_project_share_links_expires_at ON project_share_links(expires_at);

-- 项目线（自定义垂直标记线）
CREATE TABLE IF NOT EXISTS project_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name VARCHAR(255) NOT NULL,
  line_date DATE NOT NULL,
  color VARCHAR(20) DEFAULT '#f59e0b',
  visible BOOLEAN DEFAULT true,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_project_lines_project_id ON project_lines(project_id);

DROP TRIGGER IF EXISTS update_project_lines_updated_at ON project_lines;
CREATE TRIGGER update_project_lines_updated_at
  BEFORE UPDATE ON project_lines
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

-- 兼容旧库的增量字段
ALTER TABLE tasks        ADD COLUMN IF NOT EXISTS rollup BOOLEAN DEFAULT false;
ALTER TABLE tasks        ADD COLUMN IF NOT EXISTS inactive BOOLEAN DEFAULT false;
ALTER TABLE tasks        ADD COLUMN IF NOT EXISTS project_boundary VARCHAR(20) DEFAULT 'ask';
ALTER TABLE dependencies ADD COLUMN IF NOT EXISTS active BOOLEAN DEFAULT true;
ALTER TABLE tasks        ADD COLUMN IF NOT EXISTS original_start_date TIMESTAMP;
ALTER TABLE tasks        ADD COLUMN IF NOT EXISTS original_end_date TIMESTAMP;
ALTER TABLE tasks        ADD COLUMN IF NOT EXISTS baseline_end_date TIMESTAMP;
ALTER TABLE tasks        ADD COLUMN IF NOT EXISTS constraint_type VARCHAR(40) DEFAULT 'asap';
ALTER TABLE tasks        ADD COLUMN IF NOT EXISTS constraint_date TIMESTAMP;
ALTER TABLE tasks        ADD COLUMN IF NOT EXISTS deadline TIMESTAMP;
ALTER TABLE tasks        ADD COLUMN IF NOT EXISTS status VARCHAR(20);
ALTER TABLE tasks        DROP COLUMN IF EXISTS complexity;
ALTER TABLE project_versions ADD COLUMN IF NOT EXISTS is_autosave BOOLEAN DEFAULT false;

-- 分钟级项目需要保留时分秒；旧库如果仍是 DATE，迁移为 TIMESTAMP。
ALTER TABLE tasks ALTER COLUMN start_date TYPE TIMESTAMP USING start_date::timestamp;
ALTER TABLE tasks ALTER COLUMN end_date TYPE TIMESTAMP USING end_date::timestamp;
ALTER TABLE tasks ALTER COLUMN original_start_date TYPE TIMESTAMP USING original_start_date::timestamp;
ALTER TABLE tasks ALTER COLUMN original_end_date TYPE TIMESTAMP USING original_end_date::timestamp;
ALTER TABLE tasks ALTER COLUMN baseline_end_date TYPE TIMESTAMP USING baseline_end_date::timestamp;
ALTER TABLE tasks ALTER COLUMN constraint_date TYPE TIMESTAMP USING constraint_date::timestamp;
ALTER TABLE tasks ALTER COLUMN deadline TYPE TIMESTAMP USING deadline::timestamp;

-- 历史变更审计：记录对"状态日期之前"的任务所做的回溯修改
CREATE TABLE IF NOT EXISTS task_change_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  status_date_at_change TIMESTAMP,
  field VARCHAR(100) NOT NULL,
  old_value TEXT,
  new_value TEXT,
  reason TEXT,
  changed_by UUID,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_tcl_project  ON task_change_log(project_id);
CREATE INDEX IF NOT EXISTS idx_tcl_task     ON task_change_log(task_id);
CREATE INDEX IF NOT EXISTS idx_tcl_statusdt ON task_change_log(status_date_at_change);

-- 创建索引
CREATE INDEX IF NOT EXISTS idx_tasks_project_id ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_parent_id ON tasks(parent_id);
CREATE INDEX IF NOT EXISTS idx_tasks_is_deleted ON tasks(is_deleted);
CREATE INDEX IF NOT EXISTS idx_dependencies_project_id ON dependencies(project_id);
CREATE INDEX IF NOT EXISTS idx_dependencies_from_task ON dependencies(from_task_id);
CREATE INDEX IF NOT EXISTS idx_dependencies_to_task ON dependencies(to_task_id);
CREATE INDEX IF NOT EXISTS idx_task_lifecycle_task_id ON task_lifecycle(task_id);
CREATE INDEX IF NOT EXISTS idx_task_lifecycle_project_id ON task_lifecycle(project_id);

-- 为所有需要的表添加更新时间触发器
DROP TRIGGER IF EXISTS update_users_updated_at ON users;
CREATE TRIGGER update_users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

DROP TRIGGER IF EXISTS update_projects_updated_at ON projects;
CREATE TRIGGER update_projects_updated_at
  BEFORE UPDATE ON projects
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

DROP TRIGGER IF EXISTS update_tasks_updated_at ON tasks;
CREATE TRIGGER update_tasks_updated_at
  BEFORE UPDATE ON tasks
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

DROP TRIGGER IF EXISTS update_dependencies_updated_at ON dependencies;
CREATE TRIGGER update_dependencies_updated_at
  BEFORE UPDATE ON dependencies
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

-- Seed only on first setup. After the workspace has been initialized, a
-- retired/renamed account must never be recreated by a subsequent deploy.
DO $initial_accounts$
BEGIN
IF to_regclass('public.team_members') IS NOT NULL AND EXISTS (SELECT 1 FROM users) THEN
  RETURN;
END IF;
-- 保留历史普通账号
INSERT INTO users (username, email, password_hash, role)
VALUES ('administrator', 'administrator@example.com', '$2b$10$Zwy3LDurO3iD6N7Bowlj0uZDvAg33n7R7adAFsKzjN1FzL7RUn3pS', 'admin')
ON CONFLICT (username) DO NOTHING;

-- 插入默认管理员用户（首次初始化）
INSERT INTO users (username, email, password_hash,role)
VALUES ('admin', 'admin@example.com', '$2b$10$aGgOBHIbgTHw2xtl9gGjb.63smMtPpt.TpyFrlkX/COt1sq/hB9cq','administrator')
ON CONFLICT (username) DO NOTHING;

-- 插入预置项目管理员用户（密码均为 用户名 + 123）
INSERT INTO users (username, email, password_hash, role)
VALUES
  ('adminqu', 'adminqu@example.com', '$2b$10$u9nP05MR/09wl1DQa0f2qOVD.y7gKlhxprVdDA80NL9E9iv794ZoG', 'admin'),
  ('adminnn', 'adminnn@example.com', '$2b$10$bZlTlBrTbxHjqbkhbTTcjuDb5HJzTEwIJ676VsB/jVEkWaZMP6s3y', 'admin'),
  ('admingl', 'admingl@example.com', '$2b$10$95fWtQ4siUcPBYe2CtNJwexT0b5gjdW2KZBGf3etNhC5pkutbE6De', 'admin'),
  ('adminlz', 'adminlz@example.com', '$2b$10$MjJx7KuvzuA4FpVc67PUouxOB/DPl8AKvZAq12JXyY9Gbmo50fP8.', 'admin'),
  ('adminyl', 'adminyl@example.com', '$2b$10$JmI0C7C5zzjsBgLcSn6H/uhV1OfwAdyixaaI3qfM2Ae9lgFwT5YBO', 'admin'),
  ('adminbs', 'adminbs@example.com', '$2b$10$Jl6glVGC8w1xEHboXJKcH.cZwqmzGnc1Bq31TH2MlOtE1qzIN41se', 'admin'),
  ('adminhc', 'adminhc@example.com', '$2b$10$sLOxy7PA3BN9w9DQCDMveOq35Q9uZk7c6GtXpA8w44qqSBrqr2TGu', 'admin'),
  ('admingg', 'admingg@example.com', '$2b$10$8pMY4kQSVEEq1WU9C9HTBuwONIvoA9AOkoDPYjrmpRD77MUe71J8C', 'admin'),
  ('adminqz', 'adminqz@example.com', '$2b$10$HHK6ZoHCj4ZEqryLT1TuI.zkIw9wlhc.54AgAwgmTGgffIxR0cHJW', 'admin'),
  ('adminwz', 'adminwz@example.com', '$2b$10$xuXCq5UbKdH/wI9DYtC/UudZHVrb8Yc/ihUOjT4LKuU6UMQHM4fMa', 'admin'),
  ('adminbh', 'adminbh@example.com', '$2b$10$BdsXunvx3W2SQ5irBfKASOfnMnsuRQiREE7dep7XwXBMErlzu85Ky', 'admin'),
  ('admincz', 'admincz@example.com', '$2b$10$lOWdmoxS/3pfj1q1/Z1Ra..MMeZeF7JvAqOVB7jW9y1XS4bBPfTXW', 'admin'),
  ('adminlb', 'adminlb@example.com', '$2b$10$YjhdPQhp.yUDnYKgHCgUjuVdKlhKqGfRoP9StrhhGgME16FbZnixa', 'admin'),
  ('adminhz', 'adminhz@example.com', '$2b$10$dI9qIH27hk835VHLepIIM.1S7eFU/M.rCIvaXiYeiMMOsUa6x4rDG', 'admin'),
  ('adminfcg', 'adminfcg@example.com', '$2b$10$T2EpznM4rfGwTkc0xFci6ObHlEEXZWSu9S4oKbxc1zGKKm51zT5Yi', 'admin')
ON CONFLICT (username) DO NOTHING;

-- 插入预置只读用户（用户名: view  密码: view123）
-- 可查看关联的项目、试用AI功能，无法保存任何修改
INSERT INTO users (username, email, password_hash, role)
VALUES ('view', 'view@example.com', '$2b$10$BHI8V2g7p395KMBww8kGVOi9eQ7WDWg8i9bB9s42xz.7lIRPgQmG6', 'view')
ON CONFLICT (username) DO NOTHING;
END;
$initial_accounts$;
