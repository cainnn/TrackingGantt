import { isUuid } from './projectAccessPolicy'
export function validatePortfolio(body: unknown): { name: string; description: string; projectIds: string[] } {
  if (!body || typeof body !== 'object') throw new Error('项目组合数据无效')
  const b = body as Record<string, unknown>
  if (typeof b.name !== 'string' || !b.name.trim() || b.name.trim().length > 100) throw new Error('组合名称须为 1–100 个字')
  if (b.description != null && (typeof b.description !== 'string' || b.description.length > 2000)) throw new Error('组合说明最多 2000 字')
  if (!Array.isArray(b.projectIds) || b.projectIds.length > 200 || b.projectIds.some(id => !isUuid(id))) throw new Error('请选择有效项目，每个组合最多 200 个项目')
  return { name: b.name.trim(), description: (b.description as string) ?? '', projectIds: [...new Set(b.projectIds as string[])] }
}
