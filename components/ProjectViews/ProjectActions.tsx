'use client'

import { useBenefit } from '@/lib/client/useBenefit'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { copyProjectLink } from '@/lib/client/projectLinks'
import { useAppSelector } from '@/store/hooks'
import ToolbarActionMenu, { type ToolbarAction } from '../GanttChart/ToolbarActionMenu'
import WorkspaceIcon from '../WorkspaceIcon'
import ProjectSettingsPanel, { type SettingsProps } from './ProjectSettingsPanel'
import ProjectCommandDialog, { type ProjectCommand } from './ProjectCommandDialog'

interface Props extends SettingsProps {
  onFullscreen: () => void
  onProjects: () => void
  inGantt: boolean
  checkUpdates: () => void
  checking: boolean
}

export default function ProjectActions({ onFullscreen, onProjects, inGantt, checkUpdates, checking, ...props }: Props) {
  const [open, setOpen] = useState(false)
  const [command, setCommand] = useState<ProjectCommand | null>(null)
  const templates=useBenefit('templates')
  const admin = useAppSelector(s => s.auth.user?.role === 'administrator')
  const projectViewer = useAppSelector(s => !!s.auth.user?.viewProjectId)
  const manage = admin && !props.readOnly && !props.shared
  const actions: ToolbarAction[] = manage ? [
    { label: templates?'另存为模板':'另存为模板 · Advanced', disabled:!templates, icon: <WorkspaceIcon name="template" size={16} />, onSelect: () => setCommand('template'),
      help: { label: '另存为模板帮助', onSelect: () => setCommand('help') } },
    { label: '归档项目', divider: true, icon: <WorkspaceIcon name="archive" size={16} />, onSelect: () => setCommand('archive') },
    { label: '删除项目', danger: true, icon: <WorkspaceIcon name="trash" size={16} />, onSelect: () => setCommand('delete') },
  ] : []
  actions.splice(manage?1:0,0,{label:'检查后台更新',disabled:checking,onSelect:checkUpdates,
    icon:<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M17 8a7.1 7.1 0 1 0-.5 5M17 3v5h-5" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>})
  // Narrow headers move settings and navigation here when their dedicated controls disappear.
  const compact = manage ? 'project-compact-option' : undefined
  actions.push({ label: '项目设置', icon: <WorkspaceIcon name="settings" size={16} />, onSelect: () => setOpen(true), className: compact, divider: manage })
  if (!props.shared) actions.push({ label: '复制项目链接', icon: <WorkspaceIcon name="link" size={16} />,
    className: inGantt ? compact : undefined, divider: manage && !inGantt, onSelect: () => void copyProjectLink(props.projectId) })
  actions.push({ label: '全屏', icon: <WorkspaceIcon name="fullscreen" size={16} />, className: compact, onSelect: onFullscreen },
    { label: projectViewer ? '返回项目概览' : '返回所有项目', icon: <WorkspaceIcon name="folder" size={16} />, divider: !manage, className: compact, onSelect: onProjects })
  return <>
    <button className="project-settings-trigger" type="button" aria-label="项目设置" title="项目设置"
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}><WorkspaceIcon name="settings" size={19} /></button>
    <ToolbarActionMenu label="更多项目操作" align="right" iconOnly icon={<WorkspaceIcon name="more" size={18} />}
      actions={actions} />
    {open && createPortal(<ProjectSettingsPanel {...props} onClose={() => setOpen(false)} />, document.body)}
    {command && manage && createPortal(<ProjectCommandDialog command={command} projectId={props.projectId}
      projectName={props.projectName} workspaceReady={props.workspaceReady} onClose={() => setCommand(null)} />, document.body)}
  </>
}
