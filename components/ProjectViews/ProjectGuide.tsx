'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { PROJECT_VIEWS, type ProjectView } from './ProjectViews'
import './projectGuide.css'

type Step = [title: string, text: string, target: string]
const guides: Record<ProjectView, Step[]> = {
  gantt: [
    ['组织任务层级', '在组末尾连续按回车添加，按 Esc 结束。选中一个任务名称后，Shift + → 或 ← 可缩进或提升，Shift + ↑ 或 ↓ 可收起或展开摘要。右键可添加子任务。', '[aria-label="任务层级"]'],
    ['连接任务', '点选时间轴上的任务条，从左端或右端的圆点拖到另一任务的开始或完成端。两个端点的组合决定依赖类型。点击连线可按小时设置滞后或提前，也可删除这条依赖。', '[data-timeline-scroll]'],
    ['自动排程', '移动前置任务后，自动排程的后续任务会按依赖和延迟更新。点「逾期任务」标红未完成且计划完成时间已过的任务。在筛选器中可只看逾期任务。普通模式按当前时间判断，状态日期模式按红线判断。', '[data-timeline-scroll]'],
    ['选择字段', '点任务名称旁的「＋」选择「已分配和状态」或其他列。选中单元格后按空格或回车编辑，按 Shift + Enter 打开任务设置。用「自定义字段」管理项目字段和任务值。', 'button[data-guide-attributes]'],
    ['选择进度模式', '在顶部切换模式并保存。状态日期模式下，到期任务默认完成，在「状态日期版本」中填写剩余工期可顺延后续任务。普通模式的红线表示今天，双击任务填报进度，也可以在看板或列表中修改状态，进度会同步更新。', '[data-toolbar-row="progress"]'],
    ['调整甘特图视图', '点「视图」调整任务名称、负责人头像、完成样式、分隔线和行高。缩放到天后，可用「工作日」显示星期，或取消「图表上的休息日」收起非工作日。「高级按钮」控制组末尾的快捷新增。点工具栏「基线」可以设定基线或在图上显示对照条。', '.gantt-view-trigger'],
    ['保存个人布局', '视图选择会在当前浏览器记住。若要在其他设备上使用，点滑杆图标「显示设置」，在「常用布局」中保存当前布局。结束编辑后，按 Ctrl / ⌘ + S 核对计划变更并保存。', 'button[aria-label="显示设置"]'],
  ],
  board: [
    ['选择分组', '按流程状态、优先级或分配人员组织看板。列标题后的数字是该组的任务数。', '[aria-label="看板分组"]'],
    ['移动任务', '把任务卡拖到目标列，或用卡片的「更多」菜单移动。列标题的加号可添加任务和里程碑，拖动列标题只调整自己的列顺序。', '.board-columns'],
  ],
  list: [
    ['设置分组', '在平铺和分组列表之间切换。按状态、分配人员或任务类型汇总后，可在支持新增的组末尾连续按回车添加，点蓝色勾确认并结束。', '[aria-label="列表格式"]'],
    ['管理自定义字段', '点「自定义字段」选择任务、新增字段或勾选显示列。点空白列中的「填写」可复用该字段，每项任务的值独立保存。', '.task-list-toolbar button[aria-label="自定义字段"]'],
    ['筛选与导出', '在工具栏调整排序和筛选条件，点「导出」下载这份任务列表。', '.task-list-toolbar'],
  ],
  calendar: [
    ['选择日期', '切换周、月或点日期定位。点「今天」查看当前日期，在状态日期模式下可点「定位状态日期」回到红线所在日期。勾选「里程碑」显示里程碑。', '[aria-label="日历范围"]'],
    ['调整排期', '有编辑权限时可以拖动任务条，拖动右端调整结束日期。键盘左右键移动，按住 Shift 再按左右键调整结束日期。修改可撤销，核对后再保存计划。', '.calendar-scroll'],
    ['查看当日安排', '选择日期查看当天涉及的任务。点任务打开详情，有编辑权限时也可以在当天添加任务。', '.calendar-panel'],
  ],
  workload: [
    ['查看工作负载', '按时段查看成员和虚拟资源的分配工时、可用容量和超载情况。', '[aria-label="工作负载"] .view-heading'],
    ['核对分配', '查看资源对应的任务，并通过任务分配调整工时。每日容量和工作日可以在人员视图中设置。', '[aria-label="工作负载"]'],
  ],
  people: [
    ['管理项目成员', '管理员可从工作区添加成员或发出邀请。项目权限决定可见任务和操作范围，分配任务不会开通账号。项目经理还可核对进度并保存状态日期版本。', '[aria-label="项目资源类别"]'],
    ['使用虚拟资源', '需要排期但无需登录时，可在「虚拟资源」添加人员或设备。人工资源可转换为真实用户，邀请新成员时，等对方接受后再转交本项目的任务和工时。', '[aria-label="项目资源类别"]'],
  ],
  dashboard: [
    ['查看项目指标', '按状态日期核对进度、任务数量和完工日期相对基线的变化。', '.overview-metrics'],
    ['追踪具体任务', '点分布图中的分组查看对应任务，也可以从里程碑和基线偏差列表打开任务。', '.dashboard-panels'],
  ],
}
const criticalSteps: Step[] = [
  ['先连好任务', '在「更多工具」中导入 Excel 或 MS Project，也可以直接创建任务。点选任务条，将端点圆圈拖到另一条任务的开始或完成端。遗漏依赖会影响分析结果。', '[data-timeline-scroll]'],
  ['找出影响完工的任务', '点工具栏的「关键路径」。关键任务和里程碑会变红，包含这些任务的父级也会标红。深色部分仍表示已完成的进度。', '[data-critical-toggle]'],
  ['查看可用时间', '点「＋」选择「总时差和自由时差」。总时差是完工日期允许的推迟量，自由时差是后续任务不用改期的推迟量。条形右侧的斜纹显示余量。', '[aria-label="添加或隐藏任务列"]'],
  ['观察延期影响', '例如采购原需 5 天，有 9 天余量。工期改为 15 天后，自动排程的后续任务会顺延 1 天，采购也会变红。可在筛选器中勾选「只看关键任务」。', '[aria-controls="workspace-filter-panel"]'],
]
const videos = {
  general: { id: 'oHvYxFjI0B0', title: 'GanttPRO 官方任务结构视频' },
  critical: { id: '37cRJakDejY', title: 'GanttPRO 官方关键路径视频' },
}

export default function ProjectGuide({ view }: { view: ProjectView }) {
  const [mode, setMode] = useState<'closed' | 'menu' | 'video' | 'tour'>('closed')
  const [topic, setTopic] = useState<keyof typeof videos>('general')
  const [index, setIndex] = useState(0)
  const trigger = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const panelId = useId()
  const steps = topic === 'critical' ? criticalSteps : guides[view]
  const video = videos[topic]
  const open = (nextTopic: keyof typeof videos, nextMode: 'video' | 'tour') => {
    setTopic(nextTopic)
    setIndex(0)
    setMode(nextMode)
  }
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
      <header><h2 ref={heading} tabIndex={-1} id={panelId + '-title'}>{mode !== 'menu' && topic === 'critical' ? '关键路径' : PROJECT_VIEWS[view]}{mode === 'video' ? '视频' : mode === 'tour' ? '教程' : ''}</h2>
        <button aria-label="关闭使用指南" onClick={close}>×</button></header>
      {mode === 'menu' && <div className="project-guide-cards">
        {view === 'gantt' && <button onClick={() => open('general', 'video')}><span className="guide-preview guide-play" aria-hidden="true">▶</span><span>视频 <small>2:13</small></span></button>}
        <button onClick={() => open('general', 'tour')}><span className="guide-preview guide-tour" aria-hidden="true">如何使用</span><span>分步教程 <small>{guides[view].length} 步</small></span></button>
      </div>}
      {mode === 'menu' && view === 'gantt' && <div className="critical-guide">
        <strong>关键路径</strong>
        <button onClick={() => open('critical', 'video')} aria-label="观看关键路径视频">视频 1:09</button>
        <button onClick={() => open('critical', 'tour')} aria-label="关键路径分步教程">教程 {criticalSteps.length} 步</button>
      </div>}
      {mode === 'video' && <><iframe src={'https://www.youtube-nocookie.com/embed/' + video.id} title={video.title} allowFullScreen />
        <footer><button onClick={() => setMode('menu')}>返回</button><a href={'https://www.youtube.com/watch?v=' + video.id} target="_blank" rel="noreferrer">在 YouTube 播放 ↗</a></footer></>}
      {mode === 'tour' && <><div aria-live="polite"><small>第 {index + 1} 步，共 {steps.length} 步</small>
        <h3>{steps[index][0]}</h3><p>{steps[index][1]}</p></div>
        <footer><button onClick={() => index ? setIndex(index - 1) : setMode('menu')}>{index ? '上一步' : '返回'}</button>
          <button className="guide-primary" onClick={() => index + 1 === steps.length ? close() : setIndex(index + 1)}>{index + 1 === steps.length ? '完成' : '下一步'}</button></footer></>}
    </aside>, document.body)}
  </span>
}
