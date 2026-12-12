'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { PROJECT_VIEWS, type ProjectView } from './ProjectViews'
import './projectGuide.css'

type Step = [title: string, text: string, target: string]
const guides: Record<ProjectView, Step[]> = {
  gantt: [
    ['组织任务层级', '右键任务可以添加子任务或里程碑。拖动任务行调整顺序，再用展开和收起查看各阶段。', '[aria-label="任务层级"]'],
    ['连接任务', '点选时间轴上的任务条，从左端或右端的圆点拖到另一任务的开始或完成端。两个端点的组合决定依赖类型。点击连线可按小时设置滞后或提前，也可删除这条依赖。', '[data-timeline-scroll]'],
    ['自动排程', '在任务详情中设置排程模式。移动前置任务后，自动排程的后续任务会按依赖和延迟重新计算日期。用状态日期线查看该时点的进度。', '[data-timeline-scroll]'],
    ['选择字段', '用任务名称旁的「＋」显示分配、日期和时差等列。选中任务后，点「自定义字段」查看任务属性；这些属性也可以在列表中显示。', 'button[data-guide-attributes]'],
    ['按状态日期跟踪', '在视图菜单右侧调整状态日期，点击日期左侧的标记可定位时间轴。自动模式下进度会随日期变化，手工模式下采用任务填报值。修改后点击「保存」。', '[data-toolbar-row="progress"]'],
  ],
  board: [
    ['选择分组', '按流程状态、优先级或分配人员组织看板。列标题后的数字是该组的任务数。', '[aria-label="看板分组"]'],
    ['移动任务', '将已保存的任务卡拖到目标列即可更新分组。用列标题的加号在该组新建任务。', '.board-columns'],
  ],
  list: [
    ['设置分组', '在平铺和分组列表之间切换，按状态、分配人员或任务类型汇总。', '[aria-label="列表格式"]'],
    ['显示任务属性', '点表头的「＋」选择列。工具栏的「自定义属性」使用任务原有的属性定义和值。', '.grouped-task-table thead'],
    ['筛选与导出', '在工具栏调整排序和筛选条件，点「导出」下载这份任务列表。', '.task-list-toolbar'],
  ],
  calendar: [
    ['选择日期', '切换周视图和月视图，使用日期框定位要查看的时间。', '[aria-label="日历范围"]'],
    ['查看当日安排', '选择日期查看当天涉及的任务。点任务打开详情，有编辑权限时也可以在当天添加任务。', '.calendar-panel'],
  ],
  workload: [
    ['查看工作负载', '按时段查看成员和虚拟资源的分配工时、可用容量和超载情况。', '[aria-label="工作负载"] .view-heading'],
    ['核对分配', '查看资源对应的任务，并通过任务分配调整工时。每日容量和工作日可以在人员视图中设置。', '[aria-label="工作负载"]'],
  ],
  people: [
    ['管理项目成员', '在人员页面查看本项目的成员、每日容量和工作日。任务分配使用项目成员名单。', '[aria-label="项目资源类别"]'],
    ['使用虚拟资源', '切到「虚拟资源」管理设备或占位人员，在任务的「分配」中分配工时。', '[aria-label="项目资源类别"]'],
  ],
  dashboard: [
    ['查看项目指标', '按状态日期核对进度、任务数量和完工日期相对基线的变化。', '.overview-metrics'],
    ['追踪具体任务', '点分布图中的分组查看对应任务，也可以从里程碑和基线偏差列表打开任务。', '.dashboard-panels'],
  ],
}
const video = 'oHvYxFjI0B0'

export default function ProjectGuide({ view }: { view: ProjectView }) {
  const [mode, setMode] = useState<'closed' | 'menu' | 'video' | 'tour'>('closed')
  const [index, setIndex] = useState(0)
  const trigger = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const panelId = useId()
  const steps = guides[view]
  const close = () => { setMode('closed'); trigger.current?.focus() }

  useEffect(() => {
    if (mode === 'closed') return
    heading.current?.focus({ preventScroll: true })
    const dismiss = (event: KeyboardEvent) => { if (event.key === 'Escape') close() }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [mode])
  useEffect(() => {
    if (mode !== 'tour') return
    const target = document.querySelector(steps[index][2]) ?? document.querySelector('[data-toolbar-row="tasks"] .chart-more-tools')
    target?.classList.add('project-guide-highlight')
    return () => target?.classList.remove('project-guide-highlight')
  }, [mode, steps, index])

  return <span className="project-guide-entry">
    <button type="button" ref={trigger} aria-label="如何使用" title="如何使用" aria-expanded={mode !== 'closed'} aria-controls={mode !== 'closed' ? panelId : undefined}
      onClick={() => mode === 'closed' ? setMode('menu') : close()}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"><circle cx="8" cy="8" r="6.5"/><path d="M6.5 5.2v5.6L11 8Z" fill="currentColor" stroke="none"/></svg>
      <span>如何使用</span>
    </button>
    {mode !== 'closed' && createPortal(<aside className="project-guide" role="dialog" aria-labelledby={panelId + '-title'} id={panelId}>
      <header><h2 ref={heading} tabIndex={-1} id={panelId + '-title'}>{PROJECT_VIEWS[view]}{mode === 'video' ? '视频' : mode === 'tour' ? '教程' : ''}</h2>
        <button aria-label="关闭使用指南" onClick={close}>×</button></header>
      {mode === 'menu' && <div className="project-guide-cards">
        {view === 'gantt' && <button onClick={() => setMode('video')}><span className="guide-preview guide-play" aria-hidden="true">▶</span><span>视频 <small>2:13</small></span></button>}
        <button onClick={() => { setIndex(0); setMode('tour') }}><span className="guide-preview guide-tour" aria-hidden="true">如何使用</span><span>分步教程 <small>{steps.length} 步</small></span></button>
      </div>}
      {mode === 'video' && <><iframe src={'https://www.youtube-nocookie.com/embed/' + video} title="GanttPRO 官方任务结构视频" allowFullScreen />
        <footer><button onClick={() => setMode('menu')}>返回</button><a href={'https://www.youtube.com/watch?v=' + video} target="_blank" rel="noreferrer">在 YouTube 播放 ↗</a></footer></>}
      {mode === 'tour' && <><div aria-live="polite"><small>第 {index + 1} 步，共 {steps.length} 步</small>
        <h3>{steps[index][0]}</h3><p>{steps[index][1]}</p></div>
        <footer><button onClick={() => index ? setIndex(index - 1) : setMode('menu')}>{index ? '上一步' : '返回'}</button>
          <button className="guide-primary" onClick={() => index + 1 === steps.length ? close() : setIndex(index + 1)}>{index + 1 === steps.length ? '完成' : '下一步'}</button></footer></>}
    </aside>, document.body)}
  </span>
}
