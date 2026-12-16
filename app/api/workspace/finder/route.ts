import type { NextRequest } from 'next/server'
import { projectAccessSql } from '@/lib/projectAccessPolicy'
import { visibleTaskSql } from '@/lib/server/scopedProject'
import { InputError, teamApi } from '@/lib/server/teamApi'

// Apply visibility before sorting and paging. Even a task name or a hit count
// would disclose work outside a limited member's assignment.
export function GET(req: NextRequest) {
  return teamApi(req, async (db, user) => {
    const params = req.nextUrl.searchParams
    const mode = params.get('mode') || 'all'
    const q = (params.get('q') || '').trim()
    const offset = Number(params.get('offset') || 0)
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) throw new InputError('页码无效')
    if (!['all', 'projects', 'tasks', 'notices'].includes(mode) || q.length > 200 || q.includes('\0')) {
      throw new InputError('搜索条件无效')
    }
    const access = projectAccessSql(user, mode === 'notices' ? 3 : 5, 'scoped')
    const taskAccess = visibleTaskSql(user, 1, 't.id')
    if (mode === 'notices') {
      return (await db.query(`
        SELECT 'assignment' AS kind, p.id AS project_id, p.name AS project_name, t.id AS task_id,
          t.name, NULL::uuid AS entry_id, n.assigned_at AS event_time, NULL::text AS detail
        FROM task_assignment_notices n JOIN projects p ON p.id=n.project_id
        JOIN tasks t ON t.project_id=p.id AND t.id=n.task_id AND NOT t.is_deleted
        WHERE n.user_id=$1 AND n.read_at IS NULL AND (${access.sql}) AND ${taskAccess}
        UNION ALL
        SELECT 'comment', p.id, p.name, t.id, coalesce(t.name,'项目讨论'), e.id,
          e.created_at, left(e.note,160)
        FROM workspace_entries e JOIN projects p ON p.id=e.project_id
        LEFT JOIN tasks t ON t.project_id=p.id AND t.id=e.task_id AND NOT t.is_deleted
        WHERE e.kind='message' AND e.user_id IS DISTINCT FROM $1 AND (e.task_id IS NULL OR t.id IS NOT NULL)
          AND (${access.sql}) AND ${visibleTaskSql(user, 1, 'e.task_id')}
          AND NOT EXISTS (SELECT 1 FROM workspace_comment_reads r WHERE r.entry_id=e.id AND r.user_id=$1)
        ORDER BY event_time DESC, project_id, task_id, entry_id LIMIT 31 OFFSET $2`,
      [user.userId, offset, ...access.values])).rows
    }
    // A blank query opens the project directory. Only enumerate all tasks when
    // explicitly requested. Treat punctuation in task codes as literal text.
    return (await db.query(`
      SELECT 'project' AS kind, p.id AS project_id, p.name AS project_name, NULL::uuid AS task_id,
        p.name, NULL::text AS code, false AS is_milestone
      FROM projects p WHERE $3::text <> 'tasks' AND (${access.sql})
        AND strpos(lower(p.name),lower($2::text)) > 0
      UNION ALL
      SELECT 'task', p.id, p.name, t.id, t.name, t.task_code, t.is_milestone
      FROM projects p JOIN tasks t ON t.project_id=p.id AND NOT t.is_deleted
      WHERE ($3='tasks' OR ($3='all' AND $2<>'')) AND (${access.sql}) AND ${taskAccess}
        AND (strpos(lower(t.name),lower($2)) > 0 OR lower(t.task_code)=lower($2))
      ORDER BY kind, project_name, project_id, name, task_id LIMIT 31 OFFSET $4`,
    [user.userId, q, mode, offset, ...access.values])).rows
  })
}
