import type { NextRequest } from 'next/server'
import { confirmedProjectPlan, lockManagedProject, projectAdminApi } from '@/lib/server/projectManagement'
import { body, InputError } from '@/lib/server/teamApi'

export function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return projectAdminApi(req, async (db, user) => {
    const input = await body(req)
    if (typeof input.archived !== 'boolean') throw new InputError('请选择归档或恢复项目')
    const project = await lockManagedProject(db, user.teamId, (await params).id, !input.archived)
    if (input.archived) {
      await confirmedProjectPlan(db, req, project, input.projectName)
    } else if (input.archivedAt !== project.archived_at.toISOString()) {
      throw new InputError('归档记录已变化，请刷新后重新确认', 409)
    }
    const result = await db.query(`UPDATE projects SET archived_at = CASE WHEN $2 THEN clock_timestamp() ELSE NULL END
      WHERE id=$1 RETURNING id, name, archived_at`, [project.id, input.archived])
    return result.rows[0]
  })
}
