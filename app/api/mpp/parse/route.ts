import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser, requireWrite } from '@/lib/middleware'
import { success, failure } from '@/lib/result'
import { importMpp } from '@/lib/asposeTasksRunner'
import { MAX_IMPORT_FILE } from '@/lib/importPlan'

const COMPOUND_HEADER = Buffer.from('d0cf11e0a1b11ae1', 'hex')

export async function POST(req: NextRequest) {
  const auth = await getAuthUser(req)
  if (!auth.ok) return NextResponse.json(auth, { status: auth.code ?? 401 })
  const writeBlock = requireWrite(auth); if (writeBlock) return writeBlock

  let form: FormData
  try {
    form = await req.formData()
  } catch {
    return NextResponse.json(failure('Invalid multipart payload', 400), { status: 400 })
  }

  const file = form.get('file')
  if (!(file instanceof File)) {
    return NextResponse.json(failure('缺少 file 字段', 400), { status: 400 })
  }
  if (file.size === 0) {
    return NextResponse.json(failure('文件为空', 400), { status: 400 })
  }
  if (file.size > MAX_IMPORT_FILE) {
    return NextResponse.json(failure(`文件过大（>${MAX_IMPORT_FILE / 1024 / 1024}MB）`, 400), { status: 400 })
  }

  const buf = Buffer.from(await file.arrayBuffer())
  if (!/\.mpp$/i.test(file.name) || !buf.subarray(0, COMPOUND_HEADER.length).equals(COMPOUND_HEADER)) {
    return NextResponse.json(failure('请选择有效的 MS Project .mpp 文件', 400), { status: 400 })
  }
  try {
    const parsed = await importMpp(buf)
    return NextResponse.json(success(parsed))
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('MPP parse error:', msg)
    return NextResponse.json(failure(`解析 MPP 失败：${msg}`, 500), { status: 500 })
  }
}
