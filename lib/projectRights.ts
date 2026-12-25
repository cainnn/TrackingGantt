export const PROJECT_RIGHTS = {
  admin: { label: '项目管理员', help: '管理人员、项目设置、任务和成本' },
  editor: { label: '项目编辑者', help: '编辑任务、排期和依赖，不管理成员或成本' },
  advanced: { label: '高级成员', help: '可在新增任务时指定或邀请责任人、拖动本人末级任务，查看全部任务并评论，更新本人任务进度、工时和附件，状态日期模式可校正本人工期' },
  limited: { label: '受限成员', help: '可查看全部任务，新增时可指定或邀请责任人，可拖动本人末级任务，仅在本人任务上报进度、记工时、传附件和评论，状态日期模式可校正本人工期' },
  commenter: { label: '评论者', help: '查看全部任务并发表评论，不能修改任务或排期' },
} as const
export type ProjectRight = keyof typeof PROJECT_RIGHTS
export type ProjectGrant = { project_right?: ProjectRight | null; project_access?: 'view'|'edit' }
export function isProjectRight(value: unknown): value is ProjectRight {
  return typeof value === 'string' && Object.hasOwn(PROJECT_RIGHTS, value)
}
export function grantFor(value: unknown): { mode:'edit'|'view'; right:ProjectRight|null } | null {
  if (value === 'edit' || value === 'view') return { mode: value, right: null }
  if (!isProjectRight(value)) return null
  return { mode: value === 'admin' || value === 'editor' ? 'edit' : 'view', right: value }
}
export function canSeeBudget(right?: ProjectRight | null) {
  return !right || right === 'admin'
}
export function isContributor(right?: ProjectRight | null) {
  return right === 'advanced' || right === 'limited'
}
export function mayParticipate(project: ProjectGrant, kind: 'time'|'file'|'message'|'progress', assigned: boolean) {
  if (project.project_access === 'edit') return true
  if (kind === 'message' && (project.project_right === 'advanced' || project.project_right === 'commenter')) return true
  return isContributor(project.project_right) && assigned
}
export function explicitlyAssigned(meta: {people?: {userId:string}[]} | undefined, userId: string) {
  return !!meta?.people?.some(person => person.userId === userId)
}

/** Personal creation is independent of the right to edit the full plan. */
export function canCreatePersonalTask(project: ProjectGrant) {
  return project.project_right ? isContributor(project.project_right) ||
    project.project_right === 'editor' || project.project_right === 'admin' : project.project_access === 'edit'
}

/** Even project editors must be explicitly assigned on this personal reporting path. */
export function canAdjustAssignedDuration(project: ProjectGrant, assigned:boolean) {
  return assigned && canCreatePersonalTask(project)
}
