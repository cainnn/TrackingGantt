import type { NextRequest } from 'next/server'
import { projectAccessSql } from '@/lib/projectAccessPolicy'
import { visibleTaskSql } from '@/lib/server/scopedProject'
import { taskSearchTerms } from '@/lib/taskNavigation'
import { id, InputError, teamApi } from '@/lib/server/teamApi'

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
    const access = projectAccessSql(user, mode === 'notices' ? 3 : 7, 'scoped')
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
    // Start with permitted rows. Numbering before this step would expose the
    // position of siblings or a parent that a limited member cannot see.
    const project = params.has('project') ? id(params.get('project')) : null
    const words = taskSearchTerms(q)
    return (await db.query(`
      WITH RECURSIVE scope AS (
        SELECT p.id, p.name FROM projects p
        WHERE (${access.sql}) AND ($5::uuid IS NULL OR p.id=$5)
      ), visible AS (
        SELECT p.id AS project_id, p.name AS project_name, t.id, t.parent_id, t.order_index,
          t.name, t.task_code, t.is_milestone, t.assignee
        FROM scope p JOIN tasks t ON t.project_id=p.id AND NOT t.is_deleted
        WHERE ($3='tasks' OR ($3='all' AND $2<>'')) AND ${taskAccess}
      ), ranked AS (
        SELECT v.*, parent.id AS parent,
          row_number() OVER (PARTITION BY v.project_id, parent.id ORDER BY v.order_index, v.id) AS seq
        FROM visible v LEFT JOIN visible parent ON parent.project_id=v.project_id
          AND parent.id=v.parent_id AND parent.id<>v.id
      ), tree(id,sort_key,parents,title) AS (
        SELECT id, ARRAY[seq], ARRAY[]::text[], name FROM ranked WHERE parent IS NULL
        UNION ALL
        SELECT child.id, tree.sort_key || child.seq, array_append(tree.parents, tree.title::text), child.name
        FROM tree JOIN ranked child ON child.parent=tree.id
      ), assignments AS (
        SELECT w.project_id, item.key, item.value AS meta FROM scope p
        JOIN project_workspace w ON w.project_id=p.id CROSS JOIN LATERAL jsonb_each(w.task_meta) item
        WHERE ($3='tasks' OR ($3='all' AND $2<>''))
      ), directory AS (
        SELECT v.*, tree.sort_key, array_to_string(tree.sort_key,'.') AS outline,
          array_to_string(tree.parents,' › ') AS path,
          concat_ws('、',
            CASE WHEN jsonb_typeof(a.meta->'people')='array' THEN (
              SELECT string_agg(coalesce(nullif(person->>'displayName',''),person->>'username'),'、')
              FROM jsonb_array_elements(a.meta->'people') person
            ) ELSE nullif(v.assignee,'') END,
            CASE WHEN jsonb_typeof(a.meta->'virtualNames')='array' THEN (
              SELECT string_agg(value,'、') FROM jsonb_array_elements_text(a.meta->'virtualNames')
            ) END
          ) AS assigned
        FROM visible v LEFT JOIN tree ON tree.id=v.id
        LEFT JOIN assignments a ON a.project_id=v.project_id AND a.key=v.id::text
      ), results AS (
        SELECT 'project' AS kind, p.id AS project_id, p.name AS project_name, NULL::uuid AS task_id,
          p.name, NULL::text AS code, false AS is_milestone, NULL::text AS outline,
          NULL::text AS path, NULL::text AS assignee, NULL::bigint[] AS sort_key
        FROM scope p WHERE $3::text <> 'tasks' AND strpos(lower(p.name),lower($2::text)) > 0
        UNION ALL
        SELECT 'task', project_id, project_name, d.id, d.name, task_code, is_milestone,
          outline, path, assigned, sort_key
        FROM directory d WHERE NOT EXISTS (
          SELECT 1 FROM unnest($6::text[]) word WHERE NOT (
            CASE WHEN word ~ '^#[0-9]+([.][0-9]+)*$' THEN word='#'||coalesce(outline,'')
            ELSE strpos(lower(d.name),word)>0 OR lower(coalesce(task_code,''))=word
              OR (word !~ '^[0-9]+$' AND strpos(lower(assigned),word)>0) OR (cardinality($6)>1 AND
                (strpos(lower(coalesce(path,'')),word)>0 OR strpos(lower(project_name),word)>0))
            END
          )
        )
      )
      SELECT kind, project_id, project_name, task_id, name, code, is_milestone, outline, path, assignee
      FROM results ORDER BY kind, project_name, project_id, sort_key, task_id LIMIT 31 OFFSET $4`,
    [user.userId, q, mode, offset, project, words, ...access.values])).rows
  })
}
