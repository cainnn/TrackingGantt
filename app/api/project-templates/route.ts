import type { NextRequest } from 'next/server'
import { makeProjectTemplate } from '@/lib/projectTemplates'
import { confirmedProjectPlan, lockManagedProject, projectAdminApi } from '@/lib/server/projectManagement'
import { body, InputError, label } from '@/lib/server/teamApi'

export function GET(req: NextRequest) {
  return projectAdminApi(req, async (db, user) => {
    const result = await db.query(`SELECT id, name, description,
      jsonb_array_length(snapshot->'tasks') AS "taskCount",
      jsonb_array_length(snapshot->'dependencies') AS "dependencyCount",
      jsonb_array_length(jsonb_path_query_array(snapshot, '$.tasks[*] ? (@.is_milestone == true)')) AS "milestoneCount",
      snapshot->>'startDate' AS "startDate", snapshot->>'granularity' AS granularity, snapshot->>'progressMode' AS "progressMode"
      FROM project_templates WHERE team_id=$1 ORDER BY created_at DESC, id`, [user.teamId])
    return result.rows
  })
}

export function POST(req: NextRequest) {
  return projectAdminApi(req, async (db, user) => {
    const input = await body(req)
    const name = label(input.name, 120)
    const description = input.description ?? ''
    if (typeof description !== 'string' || description.length > 500 || description.includes('\0')) throw new InputError('模板说明最多 500 字')
    for (const key of ['includeNotes', 'includeValues']) {
      if (input[key] !== undefined && typeof input[key] !== 'boolean') throw new InputError('请选择有效的模板内容')
    }
    const project = await lockManagedProject(db, user.teamId, input.projectId)
    const plan = await confirmedProjectPlan(db, req, project, input.projectName)
    const snapshot = makeProjectTemplate(plan, project.time_granularity, {
      includeNotes: input.includeNotes === true, includeValues: input.includeValues === true,
    })
    const result = await db.query(`INSERT INTO project_templates (team_id, name, description, created_by, snapshot)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id, name`,
    [user.teamId, name, description.trim(), user.userId, snapshot])
    if (!result.rowCount) throw new InputError('团队里已有同名模板，请更换名称', 409)
    return result.rows[0]
  })
}
