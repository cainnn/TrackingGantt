import type { NextRequest } from 'next/server'
import { body, id, InputError, projectScope, teamApi } from '@/lib/server/teamApi'
import { assignedTaskIds, visibleActivitySql } from '@/lib/server/scopedProject'
import { canViewAllProjects, projectAccessSql } from '@/lib/projectAccessPolicy'

export function GET(req:NextRequest) {
  return teamApi(req,async(db,user)=>{
    const params=req.nextUrl.searchParams
    const projects=params.getAll('project').filter(Boolean).map(id)
    const offset=Number(params.get('offset')||0)
    if (!Number.isSafeInteger(offset)||offset<0) throw new InputError('页码无效')
    if(params.has('badge')){
      const access=projectAccessSql(user,2,'scoped')
      const found=await db.query(`SELECT EXISTS(SELECT 1 FROM workspace_entries e JOIN projects p ON p.id=e.project_id
        LEFT JOIN tasks t ON t.id=e.task_id WHERE e.kind='message' AND e.user_id IS DISTINCT FROM $1
        AND (e.task_id IS NULL OR NOT t.is_deleted) AND (${access.sql}) AND ${visibleActivitySql(user,1,'e.task_id')}
        AND NOT EXISTS(SELECT 1 FROM workspace_comment_reads r WHERE r.entry_id=e.id AND r.user_id=$1)) AS unread`,[user.userId,...access.values])
      const notices=await db.query(`SELECT count(*)::int AS total FROM task_assignment_notices n JOIN projects p ON p.id=n.project_id
        JOIN tasks t ON t.id=n.task_id AND t.project_id=p.id AND NOT t.is_deleted
        WHERE n.user_id=$1 AND n.read_at IS NULL AND (${access.sql})
          AND ${visibleActivitySql(user,1,'n.task_id')}`,[user.userId,...access.values])
      return {...found.rows[0],assignments:notices.rows[0].total}
    }
    if (params.has('thread')) {
      if (projects.length!==1) throw new InputError('请选择项目')
      const grant=await projectScope(db,user,projects[0],false,'scoped')
      const task=params.get('thread')||null
      if(grant.project_right==='limited' && (!task || !(await assignedTaskIds(db,projects[0],user.userId)).has(task))) throw new InputError('任务不存在或无权查看',404)
      const result=await db.query(`SELECT e.id,e.note,e.created_at,u.username,e.user_id=$3 AS own,(e.user_id IS DISTINCT FROM $3 AND r.entry_id IS NULL) AS unread
        FROM workspace_entries e LEFT JOIN users u ON u.id=e.user_id
        LEFT JOIN workspace_comment_reads r ON r.entry_id=e.id AND r.user_id=$3
        WHERE e.kind='message' AND e.project_id=$1 AND e.task_id IS NOT DISTINCT FROM $2::uuid
        ORDER BY e.created_at DESC,e.id DESC LIMIT 51 OFFSET $4`,[projects[0],task?id(task):null,user.userId,offset])
      return result.rows
    }
    const access=projectAccessSql(user,7,'scoped')
    const filter=params.get('filter')||'all'
    if (!['all','unread','mentions','mine','created'].includes(filter)) throw new InputError('讨论筛选无效')
    const search=(params.get('q')||'').trim().slice(0,200)
    const limited=canViewAllProjects(user)?'FALSE':`EXISTS(SELECT 1 FROM project_memberships m
      WHERE m.project_id=p.id AND m.user_id=$2 AND m.project_right='limited')`
    return (await db.query(`WITH scope AS (
      SELECT p.id,p.name,${limited} AS limited
      FROM projects p WHERE (${access.sql}) AND (cardinality($1::uuid[])=0 OR p.id=ANY($1))
    ), messages AS (
      SELECT e.project_id,e.task_id,max(e.created_at) AS latest,count(*)::int AS count,
        count(*) FILTER (WHERE e.user_id IS DISTINCT FROM $2::uuid AND r.entry_id IS NULL)::int AS unread,
        bool_or(EXISTS (SELECT 1 FROM regexp_split_to_table(e.note,'@') WITH ORDINALITY AS part(txt,n) WHERE n>1 AND starts_with(lower(txt),lower($3)) AND (length(txt)=length($3) OR substr(txt,length($3)+1,1) ~ '[[:space:][:punct:]，。！？、：；]'))) AS mentioned,
        bool_or(strpos(lower(e.note),lower($4::text))>0) AS matched
      FROM workspace_entries e JOIN scope p ON p.id=e.project_id
      LEFT JOIN workspace_comment_reads r ON r.entry_id=e.id AND r.user_id=$2
      WHERE e.kind='message' AND ${visibleActivitySql(user,2,'e.task_id')} GROUP BY e.project_id,e.task_id
    ), threads AS (
      SELECT p.id AS project_id,p.name AS project_name,t.id AS task_id,t.name,CASE WHEN NOT p.limited THEN parent.name END AS parent_name,t.created_at,
        CASE WHEN (w.task_meta->t.id::text) ? 'people' THEN (w.task_meta->t.id::text->'people') @> jsonb_build_array(jsonb_build_object('userId',$2::text))
          ELSE lower(trim(t.assignee))=lower($3) END AS mine
      FROM scope p JOIN tasks t ON t.project_id=p.id LEFT JOIN tasks parent ON parent.id=t.parent_id
      LEFT JOIN project_workspace w ON w.project_id=p.id WHERE NOT t.is_deleted AND
      (NOT p.limited OR (w.task_meta->t.id::text->'people') @> jsonb_build_array(jsonb_build_object('userId',$2::text)))
      UNION ALL SELECT p.id,p.name,NULL,'项目讨论',NULL,NULL,false FROM scope p WHERE NOT p.limited
    )
    SELECT t.project_id,t.project_name,t.task_id,t.name,t.parent_name,coalesce(m.unread,0) AS unread,coalesce(m.count,0) AS count,m.latest
    FROM threads t LEFT JOIN messages m ON m.project_id=t.project_id AND m.task_id IS NOT DISTINCT FROM t.task_id
    WHERE ($4='' OR strpos(lower(t.name),lower($4))>0 OR m.matched) AND
      ($5='all' OR ($5='unread' AND m.unread>0) OR ($5='mentions' AND m.mentioned) OR ($5='mine' AND t.mine)
       OR ($5='created' AND EXISTS(SELECT 1 FROM task_lifecycle l WHERE l.task_id=t.task_id AND l.event_type='created' AND l.created_by=$2)))
    ORDER BY (coalesce(m.unread,0)>0) DESC,m.latest DESC NULLS LAST,t.created_at DESC NULLS LAST,t.project_id,t.task_id LIMIT 51 OFFSET $6`,
      [projects,user.userId,user.username,search,filter,offset,...access.values])).rows
  })
}

export function POST(req:NextRequest) {
  return teamApi(req,async(db,user)=>{
    const data=await body(req)
    if(data.action==='readAssignments'){
      const tasks=Array.isArray(data.tasks)?data.tasks.map(id):[]
      if(!tasks.length||tasks.length>100)throw new InputError('请选择 1 至 100 条分配通知')
      const access=projectAccessSql(user,3,'scoped')
      await db.query(`UPDATE task_assignment_notices n SET read_at=now() FROM projects p
        WHERE p.id=n.project_id AND n.user_id=$1 AND n.task_id=ANY($2::uuid[]) AND n.read_at IS NULL AND (${access.sql})
          AND ${visibleActivitySql(user,1,'n.task_id')}`,
        [user.userId,tasks,...access.values])
      return true
    }
    const projectIds=Array.isArray(data.projects)?data.projects.map(id):[]
    const entries=Array.isArray(data.entries)?data.entries.map(id):[]
    if (entries.length>50 || (data.action!=='readAll' && (data.action!=='read'||!entries.length))) throw new InputError('已读请求无效')
    const access=projectAccessSql(user,5,'scoped')
    await db.query(`INSERT INTO workspace_comment_reads(entry_id,user_id)
      SELECT e.id,$1 FROM workspace_entries e JOIN projects p ON p.id=e.project_id
      WHERE e.kind='message' AND (${access.sql}) AND ${visibleActivitySql(user,1,'e.task_id')} AND (cardinality($2::uuid[])=0 OR p.id=ANY($2))
        AND ($3 OR e.id=ANY($4::uuid[])) ON CONFLICT DO NOTHING`,[user.userId,projectIds,data.action==='readAll',entries,...access.values])
    return true
  },true)
}
