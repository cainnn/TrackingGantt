'use client'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { postTeam } from '@/lib/client/teamRequest'
import { assignmentMessage, personalTaskSpan, type CreatedPersonalTask, type PersonalSelection, type PersonalTaskProject } from '@/lib/personalTask'
import { isHourlyProject } from '@/lib/projectPrecision'
import { dueAt, progressDate, progressWindow } from '@/lib/projectProgress'
import { getNowYmdHm } from '@/lib/statusDatePolicy'
import { uuid } from '@/lib/uuid'
import { enteredHours, type DurationEntry } from '@/lib/durationEntry'
import { durationSettings } from '@/lib/projectSettings'
import DurationInput from './DurationInput'
import PersonalTaskRules from './PersonalTaskRules'
import PersonalTaskAssignee from './PersonalTaskAssignee'
import { InviteLinks } from './TeamWorkspace/MemberControls'
import { emptyRules, planPersonalTask, readPersonalRules, type PersonalLink, type PersonalOptions } from '@/lib/personalTaskConditions'
import type { PersonalLocation } from '@/lib/personalTaskPlacement'
import './personal-task.css'

interface Props {
  projects: PersonalTaskProject[]
  initialLocation?: PersonalLocation
  onClose: () => void
  onCreated: (task:CreatedPersonalTask) => void
}

const times = Array.from({length:24}, (_, hour) => String(hour).padStart(2, '0') + ':00')
const when = (date:string) => date.slice(0,16).replace('T',' ')

export default function PersonalTaskDialog({projects, initialLocation, onClose, onCreated}:Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const [requestId,setRequestId] = useState(uuid)
  const [lastAdded,setLastAdded] = useState<CreatedPersonalTask|null>(null)
  const [selection,setSelection]=useState<PersonalSelection>(null)
  const [receipt,setReceipt]=useState<CreatedPersonalTask['invitation']>()
  const invite=selection&&'invite' in selection?selection.invite:null
  const submitting=useRef(false)
  const focusNextName=useRef(false)
  const [projectId, setProjectId] = useState(projects.length === 1 ? projects[0].id : '')
  const [name, setName] = useState(''), [note, setNote] = useState('')
  const [location,setLocation]=useState<PersonalLocation>(initialLocation??{parent:null})
  const [today] = useState(()=>initialLocation?.start || getNowYmdHm())
  const [date, setDate] = useState(today.slice(0,10))
  const [time, setTime] = useState(today.slice(11,13) + ':00')
  const [duration, setDuration] = useState<DurationEntry>({value:'1',unit:'day'})
  const [rules,setRules] = useState(emptyRules)
  const [options,setOptions] = useState<PersonalOptions|null>(null)
  const [picker,setPicker] = useState<PersonalLink['direction']|'parent'|'assignee'|null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const project = projects.find(p => p.id === projectId)
  const config = durationSettings(project?.project_settings,true)
  const hours = enteredHours(duration,config)
  const start = date + 'T' + time
  const settings = project?.project_settings
  const preview = useMemo(()=>{
    const initial=personalTaskSpan(start,hours,settings)
    if(!initial || !hours) return null
    try {
      const plan=planPersonalTask(initial,hours,settings,options??{tasks:[],edges:[]},readPersonalRules(rules),requestId)
      return {plan,error:''}
    } catch(e) {
      return {plan:null,error:(e as Error).message}
    }
  },[start,hours,settings,options,rules,requestId])
  const span=preview?.plan?.span
  const fitted=rules.fit && (!!rules.links.length || rules.constraintType!=='asap')
  const cutoff = project && project.progress_mode !== 'manual' ? progressDate(project.status_date, isHourlyProject(project.time_granularity)) : null
  const ready = !busy && !picker && !!project && !!name.trim() && !!span &&
    (!invite || !!(invite.name.trim() && invite.email.trim()))

  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    el.querySelector<HTMLElement>('[name=project],[name=name]')?.focus()
    return () => el.close()
  }, [])

  // Wait for React to enable the fieldset before restoring the caret.
  useLayoutEffect(() => {
    if(receipt){
      dialog.current?.scrollTo({top:0})
      dialog.current?.querySelector<HTMLElement>('h2')?.focus({preventScroll:true})
      return
    }
    if (!focusNextName.current || busy) return
    focusNextName.current=false
    dialog.current?.scrollTo({top:0})
    dialog.current?.querySelector<HTMLInputElement>('input[name=name]')?.focus({preventScroll:true})
  }, [lastAdded,busy,receipt])

  function close() {
    if(lastAdded)onCreated(lastAdded)
    else onClose()
  }

  async function submit(again=false) {
    if (submitting.current || !ready || !project || !span) return
    submitting.current=true
    setBusy(true)
    setError('')
    try {
      const saved = await postTeam<CreatedPersonalTask>('/api/projects/' + project.id + '/personal-tasks', {
        requestId, name:name.trim(), note:note.trim(), start:span.start_date.slice(0,16), hours, expectedEnd:span.end_date, rules,
        ...(selection&&'member' in selection?
          selection.member.invited?{invite:{id:selection.member.id}}:{assigneeId:selection.member.id}:invite?{invite}:{}),
        placement:{parentId:location.parent?.id??null,anchorId:location.side==='end'?null:location.anchor?.id??null,
          side:location.side==='before'?'before':'after'},
      })
      if (saved?.id !== requestId || saved.projectId !== project.id) throw new Error('未收到保存结果，请刷新后核对任务。')
      window.dispatchEvent(new Event('discussion-read'))
      if (!again && !invite) {onCreated(saved);return}
      // Keep the work context, but give every entry its own identity and conditions.
      focusNextName.current=true
      if(invite&&saved.invitation){
        // The one-time link stays in this dialog, never in the parent list or URL.
        setReceipt(saved.invitation)
        setLastAdded({...saved,invitation:{name:saved.invitation.name,mailReady:false}})
        setSelection(null)
      }else setLastAdded(saved)
      setRequestId(uuid())
      setName('');setNote('');setRules(emptyRules());setPicker(null);setOptions(null)
      setDate(span.start_date.slice(0,10));setTime(span.start_date.slice(11,16))
      const parent=location.parent?{...location.parent,summary:true}:null
      setLocation(location.anchor && location.side!=='end' && saved.number ?
        {parent,side:'after',anchor:{id:saved.id,name:saved.name,number:saved.number}} : {parent})
    } catch (e) {
      setError((e as Error).message)
    } finally {
      submitting.current=false
      setBusy(false)
    }
  }

  return <dialog ref={dialog} role="dialog" aria-labelledby={heading} className="personal-task-dialog"
    onCancel={event => {event.preventDefault(); if (!busy) close()}}>
    {receipt?<div className="personal-receipt">
      <header><h2 tabIndex={-1} id={heading}>任务已新增</h2></header>
      <div>
        <p><strong>{receipt.name}</strong> 接受邀请后，将负责「{lastAdded?.name}」。</p>
        {receipt.link?<InviteLinks links={[receipt.link]} mailReady={receipt.mailReady} onClose={close} onSending={setBusy}/>:
          <p>已关联原邀请，对方接受后即可在「我的任务」中查看。需要新链接时，请联系项目管理员。</p>}
      </div>
      <footer>
        <button type="button" disabled={busy} onClick={()=>setReceipt(undefined)}>继续新增</button>
        <button type="button" className="personal-done" disabled={busy} onClick={close}>完成</button>
      </footer>
    </div>:<form onChange={() => setError('')} onSubmit={event => {event.preventDefault(); void submit()}}
      onKeyDown={e=>{if(invite&&e.key==='Enter'&&e.target instanceof HTMLInputElement&&!e.nativeEvent.isComposing)e.preventDefault()}}>
      <header>
        <h2 id={heading}>新增任务</h2>
        <button type="button" aria-label="关闭新增任务" disabled={busy} onClick={close}>×</button>
      </header>
      <fieldset disabled={busy}>
        {projects.length === 1 ? <div className="personal-task-project">{project?.name}</div> :
          <label>所属项目<select name="project" required autoFocus value={projectId} onChange={e => {
            setProjectId(e.target.value);setOptions(null);setRules(emptyRules());setPicker(null);setLocation({parent:null})
            setSelection(null)
          }}>
            <option value="" disabled>请选择项目</option>
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select></label>}
        {lastAdded&&<p className="personal-added" role="status">已新增「{lastAdded.name}」{assignmentMessage(lastAdded)}，可以继续填写下一项。</p>}
        <label>任务名称<input name="name" required maxLength={255} autoFocus={projects.length === 1}
          placeholder={invite?'填写任务名称':'填写任务名称，按回车可连续新增'} value={name} onChange={e => setName(e.target.value)}
          onKeyDown={e=>{
            if(invite||e.key!=='Enter'||e.nativeEvent.isComposing||e.keyCode===229)return
            e.preventDefault()
            if(!e.repeat && e.currentTarget.form?.reportValidity())void submit(!e.ctrlKey&&!e.metaKey)
          }}/></label>
        {project&&<PersonalTaskAssignee key={project.id} projectId={project.id} selection={selection}
          open={picker==='assignee'} onOpen={show=>setPicker(show?'assignee':null)}
          onChange={value=>{setSelection(value);setError('')}}/>}
        <div className="personal-task-schedule">
          <label>开始日期<input name="date" type="date" required min="0100-01-01" max="9999-12-31"
            disabled={fitted&&!!span} value={fitted&&span?span.start_date.slice(0,10):date} onChange={e => setDate(e.target.value)}/></label>
          <label>开始时间<select name="time" disabled={fitted&&!!span} value={fitted&&span?span.start_date.slice(11,16):time} onChange={e => setTime(e.target.value)}>
            {times.map(t => <option key={t}>{t}</option>)}
          </select></label>
        </div>
        <div className="personal-task-duration">
          <label htmlFor={heading+'-duration'}>持续时间</label>
          {project ? <DurationInput id={heading+'-duration'} label="持续时间" config={config} entry={duration} onChange={setDuration}/>
            : <span>选择项目后，按工作日历换算小时。</span>}
        </div>
        {project&&<PersonalTaskRules key={project.id+requestId} projectId={project.id} rules={rules} options={options}
          location={location} onPlace={next=>{setError('');setLocation(next)}}
          picker={picker==='assignee'?null:picker} onPick={setPicker} onLoad={setOptions} onChange={next=>{
            if(fitted&&!next.fit&&span) {setDate(span.start_date.slice(0,10));setTime(span.start_date.slice(11,16))}
            setError('');setRules(next)
          }}/>}
        {project && (span ? <div className="personal-task-summary" role="status">
          {fitted?<div>推算开始 <strong>{when(span.start_date)}</strong></div>
            :span.start_date.slice(0,16) !== start && <div>按工作日历顺延至 {when(span.start_date)} 开始</div>}
          <div>预计完成 <strong>{when(span.end_date)}</strong></div>
          {preview?.plan?.pastDeadline && <div className="personal-task-past">预计完成时间超过截止时间 {when(rules.deadline!)}。</div>}
          {cutoff && dueAt(span.end_date, progressWindow(cutoff)) &&
            <div className="personal-task-past">按项目状态{cutoff.length === 10 ? '日期' : '时间'} {when(cutoff)}，创建后将显示为已完成。</div>}
        </div> : hours!=null && <p role="alert">{preview?.error||'请核对开始日期和持续时间。'}</p>)}
        <label>任务描述（选填）<textarea name="note" rows={2} maxLength={2000} value={note} onChange={e => setNote(e.target.value)}/></label>
        {error && <p role="alert">{error}</p>}
      </fieldset>
      <footer>
        <button type="button" onClick={close} disabled={busy}>{lastAdded?'完成':'取消'}</button>
        {!invite&&<button type="button" className="personal-again" disabled={!ready} title="新增后保留项目、责任人、父任务、时间和工期"
          onClick={e=>{if(e.currentTarget.form?.reportValidity())void submit(true)}}>新增并继续</button>}
        <button type="submit" disabled={!ready}>{busy ? '正在新增…' : invite?'新增并生成邀请':'确认新增'}</button>
      </footer>
    </form>}
  </dialog>
}
