'use client'

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useBenefit } from '@/lib/client/useBenefit'
import type { ProjectRight } from '@/lib/projectRights'
import { createPortal } from 'react-dom'
import { PROJECT_VIEWS, type ProjectView } from './ProjectViews'
import './projectGuide.css'

type Step = [title: string, text: string, target: string]
const guides: Record<ProjectView, Step[]> = {
  gantt: [
    ['组织任务层级', '在组末尾连续按回车添加，按 Esc 结束。选中一个任务名称后，Shift + → 或 ← 可缩进或提升，Shift + ↑ 或 ↓ 可收起或展开摘要。右键可添加子任务。', '[aria-label="任务层级"]'],
    ['连接任务', '点选时间轴上的任务条，从左端或右端的圆点拖到另一任务的开始或完成端。两个端点的组合决定依赖类型。点连线可按小时设置滞后或提前，也可删除依赖。按 Shift + Enter 打开任务设置，在「任务依赖」中点「定位」可查看前置或后续任务。', '[data-timeline-scroll]'],
    ['自动排程', '调整尚未到期的前置任务时，自动排程会按依赖和间隔更新后续任务。校准状态日期线前已到期的任务时，后续任务保持原排期。点「逾期任务」标红未完成且计划完成时间已过的任务。在筛选器中可只看逾期任务。普通模式按当前时间判断，状态日期模式按红线判断。', '[data-timeline-scroll]'],
    ['选择字段', '点任务名称旁的「＋」选择「已分配和状态」或其他列。选中单元格后按空格或回车编辑，按 Shift + Enter 打开任务设置。用「自定义字段」管理项目字段和任务值。', 'button[data-guide-attributes]'],
    ['选择进度模式', '在顶部切换模式并保存。状态日期模式下，已满足前置条件的到期任务默认完成。在「状态日期版本」中为未完成项填写剩余工期，后续任务保留原排期和工期。普通模式的红线表示今天，双击任务填报进度，也可以在看板或列表中修改状态，进度会同步更新。', '[data-toolbar-row="progress"]'],
    ['调整甘特图视图', '点「视图」调整任务名称、负责人头像、完成样式、分隔线和行高。缩放到天后，可用「工作日」显示星期，或取消「图表上的休息日」收起非工作日。「高级按钮」控制组末尾的快捷新增。点工具栏「基线」可以设定基线或在图上显示对照条。', '.gantt-view-trigger'],
    ['保存个人布局', '打开「筛选器」可用空格组合上级名称和任务名。点「保存筛选器」可复用条件。当前浏览器会记住视图选项，要在其他设备上恢复布局，请在「视图 → 常用布局」保存当前布局。结束编辑后，按 Ctrl / ⌘ + S 核对计划变更并保存。', '.gantt-view-trigger'],
  ],
  board: [
    ['选择分组', '按流程状态、优先级或分配人员组织看板。列标题后的数字是该组的任务数。', '[aria-label="看板分组"]'],
    ['移动任务', '把任务卡拖到目标列，或用卡片的「更多」菜单移动。列标题的加号可添加任务和里程碑，拖动列标题只调整自己的列顺序。', '.board-columns'],
  ],
  list: [
    ['设置分组', '在平铺和分组列表之间切换。按状态、分配人员或任务类型汇总后，可在支持新增的组末尾连续按回车添加，点蓝色勾确认并结束。', '[aria-label="列表格式"]'],
    ['管理自定义字段', '点「自定义字段」选择任务、新增字段或勾选显示列。点空白列中的「填写」可复用该字段，每项任务的值独立保存。', '.task-list-toolbar button[aria-label="自定义字段"]'],
    ['筛选与导出', '在「筛选器」里输入“负责人 任务名”或 #7.3，点「保存筛选器」可复用条件。点任务名称旁的编号和路径可定位到甘特图。调整排序后点「导出」下载当前列表。', '.task-list-toolbar'],
  ],
  sheets: [
    ['新建或打开工作簿', '项目编辑者可以新建空白工作簿，导入 Excel 或 CSV，也可从当前任务生成快照。底部可以切换工作簿或工作表。填写内容不会改变任务排期。', '.shared-sheets'],
    ['设置列名和格式', '点「列名」或双击表头即可设置列名。选中区域后可更改颜色、合并、换行或设置数字格式。拖动行列分隔线调整大小。', '.ss-stylebar'],
    ['一起填表', '选中单元格输入内容，按回车保存，也可以从 Excel 粘贴多行数据。支持 =SUM(B2:B10) 等公式。若两人修改同一格，可以对照后选择保留哪份内容。', '.ss-grid'],
    ['分享给项目成员', '点「共享」复制链接。管理员可设置共享范围和个人权限。对方需要登录，并拥有工作簿的访问权。权限适用于整本工作簿。', '.ss-top'],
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
    ['管理项目成员', '管理员可从工作区添加成员或发出邀请。所有项目成员都能查看完整计划。项目权限决定可执行的操作。项目经理还可核对进度并保存状态日期版本。', '[aria-label="项目资源类别"]'],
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
  ['观察延期影响', '例如采购尚未到期，原需 5 天，有 9 天余量。工期改为 15 天后，自动排程的后续任务会顺延 1 天，采购也会变红。可在筛选器中勾选「只看关键任务」。', '[aria-controls="workspace-filter-panel"]'],
]
const videos = {
  general: { id: 'oHvYxFjI0B0', title: 'GanttPRO 官方任务结构视频' },
  critical: { id: '37cRJakDejY', title: 'GanttPRO 官方关键路径视频' },
}

type GuideProps = {view:ProjectView; participant?:ProjectRight|null; manual?:boolean}

function participantSteps({view,participant,manual}:GuideProps, logs:boolean):Step[] {
  const actions = '.task-participation .join-task'
  if (participant === 'commenter') return [
    ['查看项目任务', '你可以查看项目中的任务和评论。选择「任务评论」后切换要讨论的任务。', actions],
    ['发表任务评论', '在评论区输入内容并发送。评论者无权修改任务进度、工期和工时。', actions],
  ]
  const steps:Step[] = [
    ['找到分配给我的任务', '在甘特图任务名称旁点「＋」，或在「我的任务」列表底部点「新增任务」。可以指定父任务、前置和后续任务，默认按天填工期，也能切换到小时。责任人默认为你，也可以搜索项目成员，或邀请新成员。保存后把邀请链接交给对方，接受后任务会出现在对方的「我的任务」中。拖动本人任务的编号或名称可以调整位置。点「分配给我」选择任务。' +
      (participant==='limited'?'你可以查看全部任务。其他人的任务为只读，可在筛选器中勾选「只看分配给我的任务」。':'在筛选器中勾选「只看分配给我的任务」，也可以查看或评论其他任务。'),
      '.task-participation > div:first-child'],
    ['打开任务协作', (view==='gantt'?'双击任务名或任务条，或选中任务名后按 Shift + Enter。':'')+
      '在「任务协作」中切换任务，点「在甘特图中定位」查看排期。', actions],
    manual ? ['汇报本人进度', '在本人任务的「完成比例」中填写 0 到 100 的整数，点「保存进度」。普通模式按填报值显示完成比例。', actions]
      : ['按实际工期校正计划', '在本人已排期的普通任务上点「校正计划工期」，填写实际工期。先点「预览调整」核对日期和进度，再点「确认并保存工期」。状态日期和后续任务排期保持不变。里程碑不能校正工期。', actions],
    ['记录工作', logs?'在本人任务下可以发送评论、上传附件，或在「工时」登记个人投入。登记工时不会改变任务工期。':'在本人任务下可以发送评论、上传附件。',actions],
  ]
  return steps
}

export default function ProjectGuide({view, participant, manual}:GuideProps) {
  const [mode, setMode] = useState<'closed' | 'menu' | 'video' | 'tour'>('closed')
  const [topic, setTopic] = useState<keyof typeof videos>('general')
  const [index, setIndex] = useState(0)
  const trigger = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const panelId = useId()
  const logs = useBenefit('time')
  const personal = view !== 'sheets' && !!participant && view !== 'workload' && view !== 'dashboard'
  const general = useMemo(()=>personal ? participantSteps({view,participant,manual},logs) : guides[view],
    [view,participant,manual,logs,personal])
  const steps = topic === 'critical' ? criticalSteps : general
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
        <button onClick={() => open('general', 'tour')}><span className="guide-preview guide-tour" aria-hidden="true">{personal ? participant==='commenter'?'任务评论':'我的任务' : '如何使用'}</span><span>分步教程 <small>{general.length} 步</small></span></button>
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
