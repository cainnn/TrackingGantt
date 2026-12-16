import { assignmentGates } from '@/lib/server/assignmentStatus'
import { publicProject } from '@/lib/server/scopedProject'
import { projectGranularity, invalidScheduleField } from '@/lib/projectPrecision'
import { getAccessibleProject, projectAccessModeSql } from '@/lib/projectAccess'
import { projectAccessSql } from '@/lib/projectAccessPolicy'
import { NextRequest, NextResponse } from 'next/server'
import { createHash, randomUUID } from 'crypto'
import { projectGrantKey, PROJECT_SCOPE_HEADER, workspaceKey, WORKSPACE_HEADER } from '@/lib/projectVisibility'
import pool from '@/lib/db'
import { getAuthUser, requireAdministrator } from '@/lib/middleware'
import { success, failure } from '@/lib/result'
import { computeProjectProgressPercent, progressDate, type ProjectProgressTask } from '@/lib/projectProgress'

export async function GET(req: NextRequest) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })

  const access = projectAccessSql(auth.value,1,'scoped')
  const fields = req.nextUrl.searchParams.get('fields')
  const headers:Record<string,string>={'Cache-Control':'private, no-store', [WORKSPACE_HEADER]:workspaceKey(auth.value)}
  if(fields==='menu'){
    const menu=await pool.query(`SELECT p.id,p.name,p.health_status FROM projects p WHERE ${access.sql} ORDER BY p.name,p.id`,access.values)
    return NextResponse.json(success(menu.rows),{headers})
  }
  const mode = projectAccessModeSql(auth.value, access.values.length + 1)
  const checking = fields === 'scope'
  const projectsResult = await pool.query(
    `SELECT ${checking?'p.id,p.name,p.user_id':'p.*'}, ${mode.sql} FROM projects p WHERE ${access.sql} ORDER BY p.created_at DESC,p.id`,
    [...access.values, ...mode.values],
  )
  // One batched query serves both restricted cards and live access checks.
  // A reassignment changes visibility even when no project grant has changed.
  const limited = projectsResult.rows.filter(p=>p.project_right==='limited').map(p=>p.id)
  type Assigned = ProjectProgressTask & {project_id:string}
  const assigned = new Map<string,Assigned[]>()
  if (limited.length) {
    const result=await pool.query<Assigned>(`SELECT t.project_id,t.id,t.parent_id,t.duration,t.percent_done,t.start_date,t.end_date,t.is_milestone
      FROM tasks t JOIN project_workspace w ON t.project_id=w.project_id WHERE t.project_id=ANY($1::uuid[]) AND NOT t.is_deleted AND
      (w.task_meta->t.id::text->'people') @> jsonb_build_array(jsonb_build_object('userId',$2::text)) ORDER BY t.id`,[limited,auth.value.userId])
    for(const t of result.rows) {
      if(!assigned.has(t.project_id))assigned.set(t.project_id,[])
      assigned.get(t.project_id)!.push(t)
    }
  }
  const scope = projectsResult.rows.map(p=>[p.id,p.name,p.user_id,projectGrantKey(p),assigned.get(p.id)?.map(t=>t.id)])
  headers[PROJECT_SCOPE_HEADER]=createHash('sha256').update(JSON.stringify(scope)).digest('hex')
  if(checking)return new NextResponse(null,{status:204,headers})

  // 为每个项目计算进度和预计完成时间
  const gates = await assignmentGates(pool,projectsResult.rows)
  const projects = await Promise.all(
    projectsResult.rows.map(async (p: any) => {
      const waiting = gates.get(p.id)
      const hourly = projectGranularity(p.time_granularity) === 'hour'
      if (p.project_right==='limited') {
        const rows=assigned.get(p.id)??[]
        const starts=rows.map(t=>t.start_date).filter(Boolean).sort()
        const progress=computeProjectProgressPercent(rows,progressDate(p.status_date,hourly),p.progress_mode,p.project_settings,waiting)
        const ends=rows.map(t=>t.end_date).filter(Boolean).sort()
        return {...publicProject(p,auth.value),assigned_task_count:rows.length,start_date:starts[0]??null,progress,
          estimated_end_date:ends.at(-1)?.slice(0,hourly?16:10)??null}
      }
      // Custom calendars use the same civil-time work calculation as the chart.
      const progressResult = p.project_settings ? await pool.query(
        `SELECT id, parent_id, duration, percent_done, start_date, end_date, is_milestone
          FROM tasks WHERE project_id = $1 AND is_deleted = false`, [p.id]
      ) : await pool.query(
        `SELECT
           COALESCE(SUM(t.duration), 0) as total_duration,
           COALESCE(SUM(
             t.duration *
             CASE
               WHEN t.id=ANY($5::uuid[]) THEN 0
               WHEN $3 = 'manual' OR $2::timestamp IS NULL THEN t.percent_done / 100.0
               WHEN t.end_date <= $2::timestamp OR
                 ($4::boolean AND t.end_date < date_trunc('day', $2::timestamp) + INTERVAL '1 day') THEN 1.0
               WHEN t.start_date >= $2::timestamp THEN 0
               ELSE LEAST(1.0,
                 GREATEST(0,
                   EXTRACT(EPOCH FROM ($2::timestamp - t.start_date))
                   / NULLIF(EXTRACT(EPOCH FROM (t.end_date - t.start_date)), 0)
                 ))
             END
           ), 0) as completed_duration
         FROM tasks t
         WHERE t.project_id = $1
           AND t.is_deleted = false
           AND ($3 = 'manual' OR (t.start_date IS NOT NULL AND t.end_date IS NOT NULL))
           AND t.duration IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM tasks c
             WHERE c.parent_id = t.id AND c.is_deleted = false
           )`,
        [p.id, progressDate(p.status_date, hourly), p.progress_mode, !hourly, [...waiting??[]]]
      )

      const totalDuration = Number(progressResult.rows[0]?.total_duration) || 0
      const completedDuration = Number(progressResult.rows[0]?.completed_duration) || 0
      const progress = p.project_settings
        ? computeProjectProgressPercent(progressResult.rows, progressDate(p.status_date, hourly), p.progress_mode, p.project_settings, waiting)
        : totalDuration > 0 ? Math.round((completedDuration / totalDuration) * 100) : 0

      // 预计完成时间：取所有任务中最晚的 end_date
      const endResult = await pool.query(
        `SELECT MAX(end_date) as max_end
         FROM tasks
         WHERE project_id = $1 AND is_deleted = false
           AND end_date IS NOT NULL`,
        [p.id]
      )
      const maxEnd = endResult.rows[0]?.max_end
      const estimated_end_date = maxEnd
        ? (maxEnd instanceof Date
            ? `${maxEnd.getFullYear()}-${String(maxEnd.getMonth()+1).padStart(2,'0')}-${String(maxEnd.getDate()).padStart(2,'0')}`
            : String(maxEnd).split('T')[0])
        : null

      return {
        ...publicProject(p,auth.value),
        progress,
        estimated_end_date,
      }
    })
  )

  return NextResponse.json(success(projects),{headers})
}

export async function POST(req: NextRequest) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const writeBlock = requireAdministrator(auth); if (writeBlock) return writeBlock

  const body = await req.json()
  const { name, start_date, end_date, status_date, copy_from, time_granularity, use_template } = body as {
    name?: string
    start_date?: string
    end_date?: string
    status_date?: string
    copy_from?: string
    time_granularity?: 'day' | 'hour' | 'minute'
    use_template?: boolean
  }

  if (body.progress_mode !== undefined && !['auto', 'manual'].includes(body.progress_mode)) {
    return NextResponse.json(failure('请选择有效的进度模式', 400), { status: 400 })
  }
  if (!name) {
    return NextResponse.json(failure('name is required', 400), { status: 400 })
  }

  // If copying from another project, use its dates as defaults
  let srcProject: Record<string, unknown> | null = null
  if (copy_from) {
    const srcRes = await getAccessibleProject(copy_from, auth.value)
    if (srcRes.rows.length === 0) {
      return NextResponse.json(failure('Source project not found', 404), { status: 404 })
    }
    srcProject = srcRes.rows[0]
  }

  // 粒度：显式传入 > 复制源继承 > 默认天级
  const granularity = projectGranularity(time_granularity ?? srcProject?.time_granularity)
  const precisionError = invalidScheduleField({ start_date, end_date, status_date })
  if (precisionError) return NextResponse.json(failure(precisionError, 400), { status: 400 })

  const result = await pool.query(
    'INSERT INTO projects (user_id, name, start_date, end_date, status_date, time_granularity, custom_fields, team_id, progress_mode, project_settings) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb,$8,$9,$10::jsonb) RETURNING *',
    [
      auth.value.userId,
      name,
      start_date ?? (srcProject?.start_date as string | null) ?? null,
      end_date ?? (srcProject?.end_date as string | null) ?? null,
      status_date ?? (srcProject?.status_date as string | null) ?? null,
      granularity,
      JSON.stringify(srcProject?.custom_fields ?? []),auth.value.teamId,body.progress_mode ?? 'auto',
      srcProject?.project_settings ? JSON.stringify(srcProject.project_settings) : null,
    ]
  )
  const newProject = result.rows[0]

  // Copy tasks and dependencies from source project
  if (copy_from) {
    try {
      const srcTasks = await pool.query(
        'SELECT * FROM tasks WHERE project_id = $1 AND is_deleted = false ORDER BY order_index',
        [copy_from]
      )
      const srcDeps = await pool.query(
        'SELECT * FROM dependencies WHERE project_id = $1',
        [copy_from]
      )

      // Map old task id -> new task id
      const idMap = new Map<string, string>()
      for (const t of srcTasks.rows) {
        idMap.set(t.id, randomUUID())
      }

      // Sort tasks: parents before children (topological order)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const sorted: any[] = []
      const inserted = new Set<string>()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const taskMap = new Map<string, any>(srcTasks.rows.map((t: any) => [t.id, t]))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      function addTask(t: any) {
        if (inserted.has(t.id)) return
        if (t.parent_id && taskMap.has(t.parent_id) && !inserted.has(t.parent_id)) {
          addTask(taskMap.get(t.parent_id)!)
        }
        sorted.push(t)
        inserted.add(t.id)
      }
      for (const t of srcTasks.rows) addTask(t)

      // Insert tasks (parents first)
      for (const t of sorted) {
        const newId = idMap.get(t.id)!
        const newParentId = t.parent_id ? (idMap.get(t.parent_id) ?? null) : null
        await pool.query(
          `INSERT INTO tasks (id, project_id, parent_id, task_code, name, assignee,
           start_date, end_date, duration, is_milestone, auto_schedule, note, order_index,
           is_deleted, percent_done, duration_unit, custom_values, custom_fields)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18::jsonb)`,
          [
            newId, newProject.id, newParentId, t.task_code, t.name, t.assignee,
            t.start_date, t.end_date, t.duration, t.is_milestone,
            t.auto_schedule, t.note, t.order_index,
            false, 0, t.duration_unit ?? 'day',
            JSON.stringify(t.custom_values ?? {}), t.custom_fields == null ? null : JSON.stringify(t.custom_fields),
          ]
        )
      }

      // Insert dependencies
      for (const d of srcDeps.rows) {
        const fromId = idMap.get(d.from_task_id)
        const toId = idMap.get(d.to_task_id)
        if (!fromId || !toId) continue
        await pool.query(
          `INSERT INTO dependencies (project_id, from_task_id, to_task_id, type, lag)
           VALUES ($1,$2,$3,$4,$5)`,
          [newProject.id, fromId, toId, d.type, d.lag]
        )
      }
    } catch (err) {
      console.error('Copy project tasks error:', err)
      // Project was created, tasks copy failed - still return project
    }
  } else if (use_template === true) {
    // 新建（未复制、勾选默认模板）项目：种 10 个任务，链式 FS 依赖
    //   分钟级：每个 1 小时（60 分钟），按 09:00 起每小时一格
    //   天级：每个 1 天（1440 分钟），按当天 00:00 起每天一格
    try {
      const projectStart = start_date ?? newProject.start_date as Date | string | null
      let startDt = projectStart instanceof Date
        ? projectStart
        : (projectStart ? new Date(projectStart as string) : new Date())
      if (isNaN(startDt.getTime())) startDt = new Date()
      // 天级：把起点对齐到 00:00
      startDt.setMinutes(0, 0, 0)
      if (granularity === 'day') {
        startDt = new Date(startDt.getFullYear(), startDt.getMonth(), startDt.getDate(), 0, 0, 0)
      }
      const stepMin = granularity === 'hour' ? 60 : 1440  // 每任务间隔 + 时长
      const durUnit = granularity === 'hour' ? 'minute' : 'day'
      const pad = (n: number) => String(n).padStart(2, '0')
      const fmt = (d: Date) =>
        `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}` +
        `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
      const taskIds: string[] = []
      for (let i = 0; i < 10; i++) {
        const tStart = new Date(startDt.getTime() + i * stepMin * 60_000)
        const tEnd = new Date(startDt.getTime() + (i + 1) * stepMin * 60_000)
        const id = randomUUID()
        taskIds.push(id)
        await pool.query(
          `INSERT INTO tasks (id, project_id, task_code, name, start_date, end_date,
            duration, duration_unit, is_milestone, auto_schedule, order_index,
            is_deleted, percent_done, constraint_type)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,false,true,$9,false,0,'asap')`,
          [id, newProject.id, String(i + 1), `任务${i + 1}`, fmt(tStart), fmt(tEnd), stepMin, durUnit, i + 1]
        )
      }
      // 链式 FS 依赖：任务 i+1 → 任务 i+2
      for (let i = 0; i < taskIds.length - 1; i++) {
        await pool.query(
          `INSERT INTO dependencies (project_id, from_task_id, to_task_id, type, lag)
           VALUES ($1,$2,$3,2,0)`,
          [newProject.id, taskIds[i], taskIds[i + 1]]
        )
      }
    } catch (err) {
      console.error('Seed project tasks error:', err)
    }
  }

  const savedProject = await pool.query('SELECT * FROM projects WHERE id = $1', [newProject.id])
  return NextResponse.json(success(savedProject.rows[0]), { status: 201 })
}
