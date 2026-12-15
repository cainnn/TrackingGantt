export const TEAM_SECTIONS = {
  mine: '我的任务', time: '我的时间记录', reports: '报告', load: '工作负载', message: '沟通中心', file: '附件',
} as const
export type TeamSection = keyof typeof TEAM_SECTIONS
export function isTeamSection(value: unknown): value is TeamSection {
  return typeof value === 'string' && Object.hasOwn(TEAM_SECTIONS, value)
}
export const RESOURCE_KINDS = { labor: '人工', material: '材料', fixed: '固定成本' } as const
export type ResourceKind = keyof typeof RESOURCE_KINDS
export interface VirtualResource { teamCapacity?:number; workdays?:number[]; id: string; name: string; kind: ResourceKind; rate: number; capacity: number }
export interface ResourceAssignment { resource_id: string; task_id: string; quantity: number; dailyHours?:import('./workloadCalendar').DailyHours }
export interface ResourceDirectory { canManage?:boolean; canConvert?:boolean; showCost?:boolean; revision: number; resources: VirtualResource[]; catalog: VirtualResource[]; assignments: ResourceAssignment[] }
export const costUnit = { labor: '元／小时', material: '元／件', fixed: '元／次' }
export const quantityUnit = { labor: '小时', material: '件', fixed: '元' }
export function resourceCost(kind: ResourceKind, rate: number, quantity: number) {
  return Math.round((kind === 'fixed' ? quantity : rate * quantity) * 100) / 100
}
export interface VirtualAllocation extends VirtualResource { dailyHours?:import('./workloadCalendar').DailyHours; project_id: string; task_id: string | null; quantity: number }
