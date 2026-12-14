'use client'

import { useState } from 'react'
import { createPortal } from 'react-dom'
import { copyProjectLink } from '@/lib/client/projectLinks'
import ToolbarActionMenu from '../GanttChart/ToolbarActionMenu'
import WorkspaceIcon from '../WorkspaceIcon'
import ProjectSettingsPanel, { type SettingsProps } from './ProjectSettingsPanel'

interface Props extends SettingsProps {
  onFullscreen: () => void
  onProjects: () => void
}

export default function ProjectActions({ onFullscreen, onProjects, ...props }: Props) {
  const [open, setOpen] = useState(false)
  return <>
    <button className="project-settings-trigger" type="button" aria-label="项目设置" title="项目设置"
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}><WorkspaceIcon name="settings" size={19} /></button>
    <ToolbarActionMenu label="更多项目操作" align="right" iconOnly icon={<WorkspaceIcon name="more" size={18} />}
      actions={[
        { label: '项目设置', onSelect: () => setOpen(true) },
        ...(!props.shared ? [{ label: '复制项目链接', onSelect: () => void copyProjectLink(props.projectId) }] : []),
        { label: '全屏', onSelect: onFullscreen },
        { label: '返回所有项目', divider: true, onSelect: onProjects },
      ]} />
    {open && createPortal(<ProjectSettingsPanel {...props} onClose={() => setOpen(false)} />, document.body)}
  </>
}
