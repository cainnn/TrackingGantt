'use client'
import { PROJECT_HEALTH, type ProjectHealth } from '@/lib/projectWorkspace'
export default function ProjectHealthSelect({ value = 'none', disabled, onChange }: { value?: ProjectHealth; disabled?: boolean; onChange?: (value: ProjectHealth) => void }) {
  return <select data-health={value} className="project-health-select" aria-label="项目状态" value={value} disabled={disabled || !onChange} onChange={e => onChange?.(e.target.value as ProjectHealth)}>
    {Object.entries(PROJECT_HEALTH).map(([key, meta]) => <option key={key} value={key}>{meta.label}</option>)}
  </select>
}
