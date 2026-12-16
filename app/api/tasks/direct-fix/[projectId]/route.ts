import { getAccessibleProject } from '@/lib/projectAccess'
import { NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'
import { getAuthUser, requireProjectWrite } from '@/lib/middleware'
import { success, failure } from '@/lib/result'

type Params = { params: Promise<{ projectId: string }> }

export async function POST(req: NextRequest, { params }: Params) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const writeBlock = await requireProjectWrite(auth,(await params).projectId); if (writeBlock) return writeBlock

  const { projectId } = await params

  // 验证项目所有权
  const owned = await getAccessibleProject(projectId, auth.value)
  if (owned.rows.length === 0) {
    return NextResponse.json(failure('Project not found', 404), { status: 404 })
  }

  try {
    const body = await req.json()
    const { taskId } = body

    if (!taskId) {
      return NextResponse.json(failure('taskId is required', 400), { status: 400 })
    }

    // 直接修复任务：不触发级联更新
    const client = await pool.connect()
    try {
      await client.query('BEGIN')

      // 获取前置任务的结束日期
      const depRes = await client.query(
        `SELECT d.from_task_id, t.end_date
         FROM dependencies d
         JOIN tasks t ON t.id = d.from_task_id
         WHERE d.to_task_id = $1 AND d.project_id = $2 AND d.type = 2`,
        [taskId, projectId]
      )

      if (depRes.rows.length === 0) {
        await client.query('ROLLBACK')
        return NextResponse.json(failure('No predecessor found', 400), { status: 400 })
      }

      const predecessorEndDate = depRes.rows[0].end_date
      if (!predecessorEndDate) {
        await client.query('ROLLBACK')
        return NextResponse.json(failure('Predecessor has no end date', 400), { status: 400 })
      }

      // 分钟级：保留 HH:mm:ss
      const pad = (n: number) => String(n).padStart(2, '0')
      const predEnd = predecessorEndDate instanceof Date
        ? `${predecessorEndDate.getFullYear()}-${pad(predecessorEndDate.getMonth()+1)}-${pad(predecessorEndDate.getDate())}` +
          `T${pad(predecessorEndDate.getHours())}:${pad(predecessorEndDate.getMinutes())}:${pad(predecessorEndDate.getSeconds())}`
        : String(predecessorEndDate).replace(' ', 'T').slice(0, 19)
      const newStartDateStr = predEnd

      // 获取任务工期
      const taskRes = await client.query(
        'SELECT duration FROM tasks WHERE id = $1',
        [taskId]
      )

      if (taskRes.rows.length === 0) {
        await client.query('ROLLBACK')
        return NextResponse.json(failure('Task not found', 404), { status: 404 })
      }

      const duration = taskRes.rows[0].duration || 0

      // 计算新的结束日期
      const newEndDate = new Date(predEnd + 'T00:00:00')
      newEndDate.setDate(newEndDate.getDate() + duration)
      const newEndDateStr = `${newEndDate.getFullYear()}-${String(newEndDate.getMonth()+1).padStart(2,'0')}-${String(newEndDate.getDate()).padStart(2,'0')}`

      // 直接更新任务（绕过级联逻辑）
      await client.query(
        `UPDATE tasks
         SET start_date = $1, end_date = $2, auto_schedule = true, updated_at = NOW()
         WHERE id = $3 AND project_id = $4`,
        [newStartDateStr, newEndDateStr, taskId, projectId]
      )

      await client.query('COMMIT')

      return NextResponse.json(success({
        message: '任务已修复',
        start_date: newStartDateStr,
        end_date: newEndDateStr
      }))
    } catch (err) {
      await client.query('ROLLBACK')
      throw err
    } finally {
      client.release()
    }
  } catch (err) {
    console.error('Error fixing task:', err)
    return NextResponse.json(failure('Internal server error', 500), { status: 500 })
  }
}
