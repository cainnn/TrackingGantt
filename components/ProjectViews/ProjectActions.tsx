'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { copyProjectLink } from '@/lib/client/projectLinks'
import ToolbarActionMenu from '../GanttChart/ToolbarActionMenu'
import WorkspaceIcon from '../WorkspaceIcon'

interface Props {
  projectId: string
  projectName: string
  hourly: boolean
  progress: number
  modeSwitch: ReactNode
  healthSelect: ReactNode
  readOnly: boolean
  shared: boolean
  onPeople: () => void
  onFullscreen: () => void
  onProjects: () => void
}

export default function ProjectActions({ projectId, projectName, hourly, progress, modeSwitch,
  healthSelect, readOnly, shared, onPeople, onFullscreen, onProjects }: Props) {
  const [open, setOpen] = useState(false)
  const settings = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (open) settings.current?.showModal()
  }, [open])

  return <>
    <button className="project-settings-trigger" type="button" aria-label="项目设置" title="项目设置"
      aria-haspopup="dialog" onClick={() => setOpen(true)}><WorkspaceIcon name="settings" size={19} /></button>
    <ToolbarActionMenu label="更多项目操作" align="right" iconOnly icon={<WorkspaceIcon name="more" size={18} />}
      actions={[
        { label: '项目设置', onSelect: () => setOpen(true) },
        ...(!shared ? [{ label: '复制项目链接', onSelect: () => void copyProjectLink(projectId) }] : []),
        { label: '全屏', onSelect: onFullscreen },
        { label: '返回所有项目', divider: true, onSelect: onProjects },
      ]} />
    {open && createPortal(<dialog ref={settings} className="project-settings-dialog" aria-labelledby="project-settings-title"
      onClose={() => setOpen(false)}>
      <header>
        <h2 id="project-settings-title">项目设置</h2>
        <button type="button" aria-label="关闭项目设置" onClick={() => settings.current?.close()}><WorkspaceIcon name="close" /></button>
      </header>
      <h3>{projectName}</h3>
      <p>{hourly ? '小时级' : '天级'}项目 · 进度 {progress}%{readOnly && ' · 只读'}</p>
      {healthSelect && <div className="project-setting"><span>项目状态</span>{healthSelect}</div>}
      <div className="project-setting">{modeSwitch}</div>
      {!readOnly && <p>{healthSelect && '项目状态即时更新。'}切换进度模式后，请回到项目页保存计划。</p>}
      {!shared && <button className="project-people-action" type="button" onClick={() => {
        settings.current?.close()
        onPeople()
      }}><WorkspaceIcon name="people" />项目人员与权限<WorkspaceIcon name="right" size={14} /></button>}
    </dialog>, document.body)}
  </>
}
