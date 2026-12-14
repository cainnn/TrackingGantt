import { randomUUID } from 'node:crypto'
import { NextResponse, type NextRequest } from 'next/server'
import { instantiateTemplate, TemplateError, type ProjectTemplate } from '@/lib/projectTemplates'
import { projectAdminApi } from '@/lib/server/projectManagement'
import { body, id, InputError, label } from '@/lib/server/teamApi'
import { success } from '@/lib/result'

type Params = { params: Promise<{ id: string }> }

export function DELETE(req: NextRequest, { params }: Params) {
  return projectAdminApi(req, async (db, user) => {
    const result = await db.query('DELETE FROM project_templates WHERE id=$1 AND team_id=$2', [id((await params).id), user.teamId])
    if (!result.rowCount) throw new InputError('未找到该模板，请刷新后重试', 404)
    return { deleted: true }
  })
}

/** Create the project and its entire graph in a single transaction, independent of the source. */
export function POST(req: NextRequest, { params }: Params) {
  return projectAdminApi(req, async (db, user) => {
    const input = await body(req)
    const name = label(input.name, 255)
    const result = await db.query<{ snapshot: ProjectTemplate }>(
      'SELECT snapshot FROM project_templates WHERE id=$1 AND team_id=$2 FOR SHARE', [id((await params).id), user.teamId])
    if (!result.rowCount) throw new InputError('未找到该模板，请刷新后重新选择', 404)
    const source = result.rows[0].snapshot
    const mode = input.progressMode ?? source.progressMode
    if (!['manual', 'auto'].includes(mode)) throw new InputError('进度模式无效')
    let plan
    try {
      plan = instantiateTemplate(source, input.startDate, randomUUID)
    } catch (error) {
      if (error instanceof TemplateError) throw new InputError(error.message)
      throw error
    }
    const created = await db.query(`INSERT INTO projects(user_id,team_id,name,time_granularity,progress_mode,project_settings,custom_fields)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [user.userId, user.teamId, name, source.granularity, mode, source.settings, JSON.stringify(source.customFields)])
    const project = created.rows[0].id
    if (plan.tasks.length) await db.query(`INSERT INTO tasks(
      id, project_id, parent_id, task_code, name, order_index, start_date, end_date, duration, duration_unit,
      original_start_date, original_end_date, is_milestone, auto_schedule, constraint_type, constraint_date,
      deadline, rollup, inactive, project_boundary, custom_fields, custom_values, note, percent_done)
      SELECT id, $1, parent_id, task_code, name, order_index, start_date, end_date, duration, duration_unit,
        original_start_date, original_end_date, is_milestone, auto_schedule, constraint_type, constraint_date,
        deadline, rollup, inactive, project_boundary, custom_fields, custom_values, note, 0
      FROM jsonb_populate_recordset(NULL::tasks, $2::jsonb)`, [project, JSON.stringify(plan.tasks)])
    if (plan.dependencies.length) await db.query(`INSERT INTO dependencies(project_id,from_task_id,to_task_id,type,lag,active)
      SELECT $1,from_task_id,to_task_id,type,lag,active FROM jsonb_populate_recordset(NULL::dependencies,$2::jsonb)`,
    [project, JSON.stringify(plan.dependencies)])
    if (plan.lines.length) await db.query(`INSERT INTO project_lines(project_id,name,line_date,color,visible)
      SELECT $1,name,line_date,color,visible FROM jsonb_populate_recordset(NULL::project_lines,$2::jsonb)`,
    [project, JSON.stringify(plan.lines)])
    const saved = await db.query('SELECT * FROM projects WHERE id=$1', [project])
    return NextResponse.json(success(saved.rows[0]), { status: 201 })
  })
}
