'use client'

import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { createPortal } from 'react-dom'
import { importScheduleIssues } from '@/lib/importSchedule'
import { authFetch } from '@/lib/client/authFetch'
import { resolveImportRow } from '@/lib/client/importDraft'
import { uuid } from '@/lib/uuid'
import { checkImportFile, chooseHeader, openImportBook, type CsvDelimiter, type ImportBook, type ImportSheet } from '@/lib/client/importWorkbook'
import { columnLabel, included, inferColumns } from '@/lib/client/importColumns'
import { mapImportRows } from '@/lib/client/mapImportRows'
import { mppFields, mppMappedKeys, selectMppFields, type MppField } from '@/lib/client/mppFields'
import { hasSubdayTiming, MAX_IMPORT_TASKS, validPlanDate, validateImportData, type ImportDirectory, type ParseResult } from '@/lib/importPlan'
import { alignedToHours, configurePlan, defaultResourceMap, offHourCount, resourceRows, type ResourceMap } from '@/lib/client/importOptions'
import type { ImportResult } from '@/lib/asposeTasksRunner'
import type { Project, Task, TaskCustomField } from '@/types'
import ColumnMapping, { type Mapping } from './ColumnMapping'
import { FieldButton, MppFieldPicker } from './FieldPicker'
import { Icon, MilestoneTable, PlanSummary, ResourceTable, SheetPreview } from './ImportControls'
import './import.css'

const steps=['设置项目','选择表头','匹配字段','匹配资源','设置里程碑']
type Step=0|1|2|3|4|5
const copy = [
  ['导入项目','选择文件，或将文件拖放到这里。'],
  ['设置项目','核对项目名称，选择要导入的工作表。'],
  ['选择表头行','点击包含列名的行。此行上方的内容、空行和空列将被忽略。'],
  ['选择并匹配字段','只有任务名称必填。勾选要导入的列，在下拉框中选择对应字段。点击齿轮可调整日期格式、工期单位或填充空值。'],
  ['匹配资源','将文件中的名称匹配到已有成员或虚拟资源，也可以跳过。虚拟资源不占用成员席位。'],
  ['设置里程碑','已识别的零工期任务会预选。摘要任务和有正工期的任务不能设为里程碑。'],
]
interface Props {
  current?:Project
  existingFields?:TaskCustomField[]
  existingTasks?:Task[]
  onClose:()=>void
  onCreated?:(project:Project)=>void
  onApply?:(plan:ParseResult, mode:'merge'|'replace', source:string, mapped?:string[])=>void
}
function localDate() {
  const d=new Date()
  return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10)
}
function errorText(e:unknown) { return e instanceof Error ? e.message : '无法读取，请检查文件格式' }
async function json<T>(path:string,init?:RequestInit):Promise<T> {
  const response=await authFetch(path,init)
  const data=await response.json().catch(()=>null)
  if (!response.ok || !data?.ok || !data.value) throw new Error(data?.error || (response.status===413 ? '文件或解析结果超过服务器限制，请拆分后导入' : `无法完成操作（${response.status}），请重试`))
  return data.value
}

export default function ImportWizard({current,existingFields=[],existingTasks,onClose,onCreated,onApply}:Props) {
  const modal=useRef<HTMLDialogElement>(null), fileInput=useRef<HTMLInputElement>(null), body=useRef<HTMLDivElement>(null)
  const request=useRef<AbortController|null>(null)
  const [requestId]=useState(uuid)
  const [step,setStep]=useState<Step>(0)
  const [busy,setBusy]=useState(''), [error,setError]=useState(''), [drag,setDrag]=useState(false)
  const [file,setFile]=useState<File>()
  const [name,setName]=useState(''), [date,setDate]=useState(localDate), [time,setTime]=useState('00')
  const [progress,setProgress]=useState<'auto'|'manual'>(current?.progress_mode ?? 'auto')
  const [hourly,setHourly]=useState(false)
  const [csv,setCsv]=useState<CsvDelimiter>('auto')
  const [book,setBook]=useState<ImportBook>(), [sheet,setSheet]=useState<ImportSheet>(), [header,setHeader]=useState<number|null>(1)
  const [mapping,setMapping]=useState<Mapping>()
  const [mpp,setMpp]=useState<ParseResult>(), [align,setAlign]=useState(false)
  const [mppSelection,setMppSelection]=useState<MppField[]>()
  const [picking,setPicking]=useState(false), [includeLines,setIncludeLines]=useState(true)
  const [mode,setMode]=useState<'merge'|'replace'>('merge'), [replaceOk,setReplaceOk]=useState(false)
  const [directory,setDirectory]=useState<ImportDirectory>()
  const [overrides,setOverrides]=useState<ResourceMap>(new Map()), [selected,setSelected]=useState<Set<string>>()
  const [keepDates,setKeepDates]=useState(false)
  const [submitting,setSubmitting]=useState(false)
  const status=date+(time==='00'?'':'T'+time+':00:00')
  const mapped=useMemo(()=>mapping && mapImportRows(mapping.rows,mapping.columns,{
    date:validPlanDate(date)?date:localDate(),hourly,book,delimiter:mapping.delimiter,ganttExport:sheet?.ganttExport,
  }),[mapping,date,hourly,book,sheet])
  const mppOptions=useMemo(()=>mpp ? mppFields(mpp) : [],[mpp])
  const selectedMpp=mppSelection ?? mppOptions
  const mppPlan=useMemo(()=>mpp && selectMppFields(mpp,selectedMpp,validPlanDate(date)?date:localDate(),hourly),
    [mpp,selectedMpp,date,hourly])
  const invalidMpp=useMemo(()=>mppPlan && validateImportData(mppPlan.tasks,mppPlan.dependencies)[0],[mppPlan])
  const partial=useMemo(()=>mppPlan && !invalidMpp ? offHourCount(mppPlan) : 0,[mppPlan,invalidMpp])
  const plan=useMemo(()=>mppPlan && partial && align ? alignedToHours(mppPlan) : mppPlan ?? mapped,[mppPlan,mapped,partial,align])
  const columns=useMemo(()=>mapping?.columns.filter(included) ?? [],[mapping])
  const keys=useMemo(()=>mpp ? mppMappedKeys(selectedMpp) : columns.map(c=>c.key),[columns,mpp,selectedMpp])
  const fieldNames=mpp ? selectedMpp.map(f=>f.title) : columns.map(columnLabel)
  const hasAssignments=keys.includes('assignee')
  const matches=useMemo(()=>{
    if (!directory || !plan) return new Map<string,string>()
    const result=defaultResourceMap(plan.tasks,directory,true)
    for (const [key,value] of overrides) if (result.has(key)) result.set(key,value)
    return result
  },[overrides,directory,plan])
  const milestones=useMemo(()=>selected ?? new Set(plan?.tasks.filter(t=>t.is_milestone).map(t=>t.task_code)),[selected,plan])
  const final=step===5 || !!mpp
  const missingCodes=!keys.includes('code') && !keys.includes('wbs')
  const existing=useMemo(()=>new Map(existingTasks?.filter(t=>!t.is_deleted).map(t=>[t.task_code,t])),[existingTasks])
  const merge=!!current && mode==='merge' && !missingCodes
  const configured=useMemo(()=>final && plan && directory ? configurePlan(plan,directory,matches,milestones,hasAssignments) : undefined,
    [final,plan,directory,matches,milestones,hasAssignments])
  const preview=useMemo(()=>{
    if (!configured || !merge) return configured
    return {...configured,tasks:configured.tasks.map(t=>resolveImportRow(t,existing.get(t.task_code),keys))}
  },[configured,merge,existing,keys])
  const previewMilestones=new Set(preview?.tasks.filter(t=>t.is_milestone).map(t=>t.task_code))
  const eligible=useMemo(()=>{
    const options=new Set(mapped?.eligible)
    if (merge && preview) {
      const hasSchedule=keys.some(k=>['start','end','duration','milestone'].includes(k))
      for (const t of preview.tasks) if (existing.has(t.task_code) && (!hasSchedule || (t.duration ?? 0)>0))
        options.delete(t.task_code)
    }
    return options
  },[existing,keys,mapped,merge,preview])
  const scheduleIssues=useMemo(()=>preview && !invalidMpp ? importScheduleIssues(preview) : [],[preview,invalidMpp])
  const conflicting=new Set(scheduleIssues.map(x=>x.taskId))
  const useHours=current ? current.time_granularity==='hour' : hourly || time!=='00' || !!plan && hasSubdayTiming(plan)
  const kind=mpp?'MPP':book?.separator?'CSV':'Excel'
  const overlapping=missingCodes ? 0 : plan?.tasks.filter(t=>existing.has(t.task_code)).length ?? 0

  function go(to:Step) {
    setError('');setStep(to);setReplaceOk(false);setKeepDates(false)
    body.current?.scrollTo(0,0)
  }
  function changeSheet(s:ImportSheet) {
    setSheet(s);setHeader(s.headerRow);setMapping(undefined)
    setSelected(undefined);setOverrides(new Map());setError('')
  }
  async function load(f:File, sep:CsvDelimiter='auto',keepSettings=false) {
    request.current?.abort()
    const controller=new AbortController()
    request.current=controller
    const {signal}=controller
    setError('');setBusy(/\.mpp$/i.test(f.name)?'正在解析 MS Project 文件…':'正在读取工作表…')
    try {
      checkImportFile(f)
      const [loaded,data]=await Promise.all([
        json<ImportDirectory>('/api/projects/import'+(current?'?project='+encodeURIComponent(current.id):''),{signal,cache:'no-store'}),
        /\.mpp$/i.test(f.name) ? (async()=>{
          const data=new FormData(); data.append('file',f)
          const result=await json<ImportResult>('/api/mpp/parse',{method:'POST',body:data,signal})
          const parsed:ParseResult={tasks:result.tasks,dependencies:result.dependencies,statusDate:result.status_date,
            projectLines:result.project_lines,customFields:result.custom_fields}
          if (!parsed.tasks.length || parsed.tasks.length>MAX_IMPORT_TASKS) throw new Error('MPP 需要包含 1 至 10000 个任务')
          // Codes identify the graph and the original rows. Optional data is
          // validated after field selection so the user can omit a broken field.
          const invalid=validateImportData(parsed.tasks,parsed.dependencies).find(e=>e.type==='invalid_code' || e.type==='invalid_name')
          if (invalid) throw new Error(invalid.message)
          return {plan:parsed,hour:result.time_granularity==='hour' || hasSubdayTiming(parsed)}
        })() : (async()=>{
          const src=openImportBook(await f.arrayBuffer(),f.name,sep)
          const active=src.names.find(n=>/^(任务|任务列表|tasks|任务清单|计划)$/i.test(n)) ?? src.names[0]
          return {book:src,sheet:src.sheet(active)}
        })()
      ])
      if (signal.aborted) return
      const fileStatus='plan' in data ? data.plan.statusDate : data.book.statusDate
      setDirectory(loaded);setFile(f);setCsv(sep);setAlign(false);setIncludeLines(true);setMppSelection(undefined)
      setMpp('plan' in data?data.plan:undefined)
      setBook('book' in data?data.book:undefined)
      if ('sheet' in data) changeSheet(data.sheet)
      else {setSheet(undefined);setMapping(undefined);setSelected(undefined);setOverrides(new Map())}
      if (!keepSettings) {
        setName((current?.name ?? f.name.replace(/\.[^.]+$/,'')).slice(0,255))
        const target=current?.status_date || fileStatus || localDate()
        setDate(target.slice(0,10));setTime(target.slice(11,13)||'00')
        setHourly(current ? current.time_granularity==='hour' : 'hour' in data && data.hour)
      }
      go(1)
    } catch(e) {if(!signal.aborted)setError(errorText(e))}
    finally {if(!signal.aborted)setBusy('')}
  }
  useEffect(()=>{
    const d=modal.current!
    const previous=document.body.style.overflow
    document.body.style.overflow='hidden'
    d.showModal()
    return ()=>{request.current?.abort();d.close();document.body.style.overflow=previous}
  },[])
  function drop(e:DragEvent) {
    e.preventDefault();setDrag(false)
    if (busy || submitting || step>1) return
    if (e.dataTransfer.files.length!==1) {setError('每次请选择一个文件');return}
    void load(e.dataTransfer.files[0])
  }
  function back() {
    if (step===1) {setFile(undefined);setMpp(undefined);setBook(undefined);setMapping(undefined);go(0)}
    else go(step===5 && !hasAssignments ? 3 : step-1 as Step)
  }
  async function next() {
    if (submitting || busy) return
    setError('')
    try {
      if (!name.trim()) throw new Error('请输入项目名称')
      if (!validPlanDate(status)) throw new Error('请填写有效的状态日期')
      if (!final) {
        if (step===1) go(2)
        if (step===2 && sheet && book) {
          if (!mapping) {
            const {headers,rows}=chooseHeader(sheet,header)
            if (!rows.length) throw new Error('表头下方没有任务，请重新选择表头或选择无表头')
            setMapping({rows,columns:inferColumns(headers,rows,book,existingFields)})
          }
          go(3)
        }
        if (step===3 && !mapped?.issues.length) go(hasAssignments ? 4 : 5)
        if (step===4) go(5)
        return
      }
      if (!configured || !preview || !directory || invalidMpp || mapped?.issues.length || partial && !align || current && mode==='replace' && !replaceOk) return
      const ready={...configured,statusDate:status}
      if (conflicting.size) {
        if (!keepDates) throw new Error('请确认如何处理排期冲突')
        ready.tasks=configured.tasks.map((t,i)=>({...t,auto_schedule:!conflicting.has(t.task_code) && preview.tasks[i].auto_schedule}))
      }
      if (!includeLines || !ready.projectLines?.length) delete ready.projectLines
      if (current && onApply) {
        onApply(ready,mode,kind,conflicting.size ? [...keys,'auto'] : keys)
      } else {
        setSubmitting(true)
        const project=await json<Project>('/api/projects/import',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({...ready,requestId,name:name.trim(),teamId:directory.teamId,progress_mode:progress,time_granularity:useHours?'hour':'day'})})
        onCreated?.(project)
      }
      onClose()
    } catch(e) {setError(errorText(e));setSubmitting(false)}
  }
  const disabled=!!(submitting || busy || invalidMpp || conflicting.size && !keepDates || step===3 && mapped?.issues.length || partial && !align ||
    final && current && mode==='replace' && !replaceOk)
  const info=mpp ? ['导入 MS Project','选择需要的字段，核对资源和排期后再导入。'] :
    step===1 && current ? ['选择工作表','选择导入到当前项目的工作表。更改将在保存后写入。'] : copy[step]

  return createPortal(<dialog className="pi-modal" ref={modal} aria-label={current?'导入到当前项目':'导入新项目'}
    onCancel={e=>{e.preventDefault();if(!submitting)onClose()}}
    onDrop={drop} onDragOver={e=>{e.preventDefault();if(!step)setDrag(true)}} onDragLeave={e=>{
      if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDrag(false)
    }}>
    <div className={'pi-frame'+(step<3?' pi-art':'')}>
      <header className="pi-nav">
        <div className="pi-title"><Icon name="import" size={20}/><strong>{current?'导入到当前项目':'导入新项目'}</strong></div>
        {step>0 && !mpp && <ol aria-label="导入步骤">{steps.map((label,i)=><li key={label} aria-current={step===i+1?'step':undefined}
          className={step>i+1?'pi-done':''}>{i>0 && <Icon name="right" size={13}/>}<span>{i+1}. {label}</span></li>)}</ol>}
        <button type="button" className="pi-icon" aria-label="关闭导入" title="关闭导入" disabled={submitting} onClick={onClose}><Icon name="close" size={20}/></button>
      </header>
      <input hidden ref={fileInput} aria-label="选择导入文件" type="file" accept=".xlsx,.xls,.csv,.mpp"
        onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void load(f)}}/>
      <div ref={body} className={`pi-body pi-step-${step}`} aria-busy={!!busy || submitting}>
        {step<3 && <div aria-hidden="true" className="pi-graphic">{Array.from({length:14},(_,i)=><i key={i}/>)}</div>}
        <div className="pi-content">
          <div className="pi-intro">
            <div><h2>{info[0]}</h2><p>{info[1]}</p></div>
            {!!step && <div className="pi-actions">
              <button type="button" className="pi-secondary" disabled={!!busy || submitting} onClick={back}><Icon name="back"/>上一步</button>
              <button type="button" className="pi-primary" disabled={disabled} onClick={next}>
                {submitting?'正在导入…':final ? current?'应用到草稿':'导入项目' : '下一步'}
              </button>
            </div>}
          </div>
          {error && <div className="pi-error" role="alert">{error}</div>}
          {busy && <div className="pi-loading" role="status"><span/>{busy}</div>}
          {!step && !busy && <div className={'pi-drop'+(drag?' is-over':'')} onClick={()=>fileInput.current?.click()}>
            <button type="button" autoFocus className="pi-primary" onClick={e=>{e.stopPropagation();fileInput.current?.click()}}>
              <Icon name="upload" size={19}/>导入数据
            </button>
            <p>Excel（.xlsx、.xls）、CSV 或 MS Project（.mpp）</p><small>单个文件不超过 20 MB</small>
          </div>}
          {step===1 && file && <div className={'pi-setup'+(mpp?' pi-direct':'')}>
            <div className="pi-file">
              <Icon name="file" size={38}/>
              <label className="pi-stack"><span>{current?'目标项目':'项目名称'}</span>
                <input aria-label="项目名称" value={name} maxLength={255} readOnly={!!current} onChange={e=>setName(e.target.value)}/>
              </label>
              <button type="button" className="pi-link" disabled={!!busy || submitting} onClick={()=>fileInput.current?.click()}>更换文件<Icon name="refresh"/></button>
            </div>
            <div className="pi-file-name" title={file.name}>{file.name} · {Math.max(1,Math.round(file.size/1024))} KB</div>
            <div className="pi-settings">
              <div className="pi-stack"><span>{progress === 'manual' ? '保留的状态日期' : '状态日期'}</span>
                <div className="pi-date"><input type="date" aria-label="状态日期" value={date} onChange={e=>setDate(e.target.value)}/>
                  {(hourly || time!=='00') && <select aria-label="状态时间" value={time} onChange={e=>setTime(e.target.value)}>
                    {Array.from({length:24},(_,i)=><option key={i} value={String(i).padStart(2,'0')}>{String(i).padStart(2,'0')}:00</option>)}
                  </select>}
                </div>
              </div>
              <label className="pi-stack">进度模式
                <select value={progress} disabled={!!current} onChange={e=>setProgress(e.target.value as 'auto'|'manual')}>
                  <option value="auto">状态日期模式，按日期自动计算</option><option value="manual">普通模式，读取文件进度</option>
                </select>
              </label>
              {!mpp && !current && <label className="pi-stack">时间单位
                <select value={hourly?'hour':'auto'} onChange={e=>setHourly(e.target.value==='hour')}>
                  <option value="auto">自动识别</option><option value="hour">小时</option>
                </select>
              </label>}
              {book?.separator && <label className="pi-stack">CSV 分隔符
                <select value={csv} onChange={e=>void load(file,e.target.value as CsvDelimiter,true)}>
                  <option value="auto">自动识别</option><option value=",">逗号</option><option value=";">分号</option>
                  <option value={'\t'}>制表符</option><option value="|">竖线</option>
                </select>
              </label>}
            </div>
            {current && (book?.statusDate || mpp?.statusDate) && <button type="button" className="pi-link pi-original" onClick={()=>{
              const s=book?.statusDate || mpp?.statusDate
              if (s) {setDate(s.slice(0,10));setTime(s.slice(11,13)||'00')}
            }}>使用文件状态日期 {(book?.statusDate || mpp?.statusDate)?.replace('T',' ')}</button>}
            {sheet && book && <>
              <SheetPreview sheet={sheet} header={header}/>
              <div className="pi-tabs" aria-label="工作表">{book.names.map(n=>
                <button type="button" aria-pressed={sheet.name===n} key={n} onClick={()=>{
                  if (sheet.name!==n) try {changeSheet(book.sheet(n))} catch(e){setError(errorText(e))}
                }}>{n}</button>)}
              </div>
            </>}
            {mpp && !!partial && <label className="pi-check pi-tip"><input type="checkbox" checked={align} onChange={e=>setAlign(e.target.checked)}/>
              文件有 {partial} 项时间不是整点。同意将开始、限制和状态时间向下取整，完成时间和工期向上取整，依赖间隔四舍五入到小时。里程碑保持同一时刻。
            </label>}
          </div>}
          {step===2 && sheet && <>
            <div className="pi-tools"><button type="button" className="pi-secondary" aria-pressed={header===null} onClick={()=>{
              setHeader(header===null ? sheet.headerRow : null);setMapping(undefined);setSelected(undefined);setError('')
            }}>{header===null && <Icon name="check"/>}我的文件没有表头</button>
              <span className="pi-muted">{header===null?'将从第一行读取任务':`已选第 ${header} 行 · ${sheet.rows.filter(r=>r.number>header).length} 行数据`}</span>
            </div>
            <SheetPreview sheet={sheet} header={header} select={n=>{
              if (header!==n) {setHeader(n);setMapping(undefined);setSelected(undefined);setError('')}
            }}/>
          </>}
          {step===3 && mapped && mapping && <ColumnMapping mapping={mapping} fields={existingFields} plan={mapped} date={date}
            onChange={m=>{setError('');setMapping(m);setSelected(undefined)}}/>}
          {step===4 && directory && plan && <ResourceTable plan={plan} directory={directory} matches={matches} onChange={setOverrides}/>}
          {final && plan && preview && configured && directory && <>
            <div className="pi-review">
              {mpp ? <FieldButton count={selectedMpp.length} total={mppOptions.length} open={()=>setPicking(true)}/> :
                <button type="button" className="pi-secondary pi-pick" onClick={()=>go(3)}><Icon name="fields"/>更改字段</button>}
              <details>
                <summary>已选 {fieldNames.length} 项，跳过 {(mpp ? mppOptions.length : mapping?.columns.length ?? 0)-fieldNames.length} 项</summary>
                <p>{fieldNames.join('、')}</p>
              </details>
              {!!plan.projectLines?.length && <label className="pi-check"><input type="checkbox" checked={includeLines}
                onChange={e=>{setIncludeLines(e.target.checked);setReplaceOk(false)}}/>
                导入 {plan.projectLines.length} 条项目线{current && '（替换已有项目线）'}
              </label>}
            </div>
            {picking && mpp && <MppFieldPicker fields={mppOptions} selected={selectedMpp} close={()=>setPicking(false)}
              save={items=>{
                setPicking(false);setMppSelection(items);setError('');setKeepDates(false);setReplaceOk(false);setAlign(false)
              }}/>}
            {invalidMpp && <p role="alert" className="pi-error">{invalidMpp.message}。可跳过相关字段或更换文件。</p>}
            <PlanSummary plan={configured} milestones={previewMilestones}/>
            <p className="pi-status">{useHours?'小时':'天'}级项目　·　{progress==='manual'
              ? '普通模式，' + (keys.includes('percent')?'使用文件中的完成比例':'未选完成比例') + '。状态日期为 ' + status.replace('T',' ')
              : '按状态日期 ' + status.replace('T',' ') + ' 自动计算进度' + (keys.includes('percent')?'，保留文件中的完成比例供普通模式使用':'')}</p>
            {conflicting.size>0 && <div className="pi-conflicts">
              <details><summary>有 {conflicting.size} 个任务的日期与前置依赖或限制冲突，查看详情</summary>
                {scheduleIssues.map(issue=><p key={issue.id}>{issue.message}。{issue.detail}</p>)}
              </details>
              <label className="pi-check"><input type="checkbox" checked={keepDates} onChange={e=>setKeepDates(e.target.checked)}/>保留文件日期，将这些任务改为手动排程。也可以返回修改原始排期。</label>
            </div>}
            {mpp && hasAssignments && <details className="pi-match-summary"><summary>资源匹配 · {resourceRows(plan.tasks).length} 个源名称，默认使用虚拟资源</summary>
              <ResourceTable plan={plan} directory={directory} matches={matches} onChange={setOverrides}/>
            </details>}
            {current && <div className="pi-existing">
              <div className="pi-tools"><strong>导入到「{current.name}」</strong>
                <label><input type="radio" name="import-mode" value="merge" checked={mode==='merge'} onChange={()=>{setMode('merge');setReplaceOk(false);setKeepDates(false)}}/>合并</label>
                <label><input type="radio" name="import-mode" value="replace" checked={mode==='replace'} onChange={()=>{setMode('replace');setKeepDates(false)}}/>替换</label>
              </div>
              {mode==='merge' ? <p>{missingCodes ? `未选任务编码或 WBS，将全部新增 ${plan.tasks.length} 个任务并分配新编码。` :
                `按任务编码更新 ${overlapping} 个，新增 ${plan.tasks.length-overlapping} 个。保留其他任务和未选字段的原值。`}</p> :
                <label className="pi-check"><input type="checkbox" checked={replaceOk} onChange={e=>setReplaceOk(e.target.checked)}/>我确认替换现有 {existing.size} 个任务及其依赖，包括尚未保存的更改。</label>}
              {mode==='merge' && hasAssignments && overlapping>0 && <p>分配为空或资源全部跳过时保留原分配，其余行使用匹配后的分配。</p>}
              <p>先应用到本地草稿，可撤销。点击甘特图的「保存」并确认后才会写入项目。</p>
            </div>}
            {mpp && !keys.includes('start') && <p className="pi-tip">未选择任务排期，新任务将按状态日期和已选依赖生成排期。</p>}
            {mpp && !invalidMpp && <details className="pi-match-summary pi-mpp-preview"><summary>任务预览 · {preview.tasks.length} 项</summary>
              <MilestoneTable plan={preview} eligible={eligible} value={previewMilestones}/>
            </details>}
            {!!mapped?.warnings.length && mapped.warnings.map(w=><div className="pi-tip" key={w}>{w}</div>)}
            {step===5 && mapped && <MilestoneTable plan={preview} eligible={eligible} value={previewMilestones}
              change={v=>setSelected(new Set([...v].filter(code=>eligible.has(code))))}/>}
          </>}
        </div>
      </div>
    </div>
  </dialog>,document.body)
}
