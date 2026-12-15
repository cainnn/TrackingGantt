import { type NextRequest, NextResponse } from 'next/server'
import pool from '@/lib/db'
import { getAuthUser } from '@/lib/middleware'
import { isUuid } from '@/lib/projectAccessPolicy'
import { failure, success } from '@/lib/result'
import { lockAndCheckPlan, PLAN_REVISION_HEADER } from '@/lib/server/planRevision'
import { prepareStatus, readStatusVersions, saveStatusVersion, statusProject, StatusVersionError } from '@/lib/server/statusVersions'
import { visibleMeta } from '@/lib/server/scopedProject'
import { StatusInputError } from '@/lib/statusVersion'

type Params = { params: Promise<{ id: string }> }
const fail = (message: string, code: number) => NextResponse.json(failure(message, code), { status: code })
const privateHeaders = { 'Cache-Control': 'private, no-store' }

async function handle(req: NextRequest, { params }: Params, writing: boolean) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  if (auth.value.shareProjectId) return fail('仅项目成员可访问状态日期版本', 403)
  const { id } = await params
  if (!isUuid(id)) return fail('项目不存在', 404)
  const versionId = req.nextUrl.searchParams.get('id')
  if (versionId !== null && !isUuid(versionId)) return fail('无效的状态日期版本', 400)
  const prepare = req.nextUrl.searchParams.get('prepare') === '1'
  const revision = req.headers.get(PLAN_REVISION_HEADER)
  const body = writing ? await req.json().catch(() => null) : null
  const client = await pool.connect()
  try {
    await client.query(writing ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    // Revision validation must follow the idempotency check for a lost response.
    if (writing) await lockAndCheckPlan(client, id, new Headers(), true)
    const {hourly,project} = await statusProject(client, id, auth.value, writing || prepare, writing)
    if (writing) {
      if (!revision || !/^[a-f0-9]{64}$/.test(revision)) throw new StatusVersionError('请先读取最新计划再保存状态日期版本', 428)
      const result = await saveStatusVersion(client, id, auth.value, hourly, body, revision)
      await client.query('COMMIT')
      return NextResponse.json(success(result), { status: result.replay ? 200 : 201,
        headers: { ...privateHeaders, [PLAN_REVISION_HEADER]: result.plan.revision } })
    }
    const value = prepare ? (await prepareStatus(client, id, hourly)).source : await readStatusVersions(client, id, versionId)
    if(versionId && !prepare && value.snapshot?.workspace?.taskMeta) {
      const workspace=value.snapshot.workspace
      workspace.taskMeta=visibleMeta(workspace.taskMeta,project,auth.value.userId)
    }
    await client.query('COMMIT')
    return NextResponse.json(success(value), { headers: privateHeaders })
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    if (err instanceof StatusInputError) return fail(err.message, 400)
    if (err instanceof StatusVersionError) return fail(err.message, err.code)
    if (['23505', '55P03', '40001', '40P01'].includes((err as { code?: string })?.code ?? '')) {
      return fail('项目正在被更新，请重新读取并核对', 409)
    }
    console.error('Status version transaction failed', err)
    return fail(writing ? '未能保存状态日期版本，请重试' : '无法读取状态日期版本', 500)
  } finally { client.release() }
}

export const GET = (req: NextRequest, context: Params) => handle(req, context, false)
export const POST = (req: NextRequest, context: Params) => handle(req, context, true)
