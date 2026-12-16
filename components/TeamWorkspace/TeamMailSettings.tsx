'use client'

import {useEffect, useRef, useState, type FormEvent} from 'react'
import {postTeam, teamRequest} from '@/lib/client/teamRequest'
import {
  mailTestLabel, needsMailPassword, type MailConnection, type MailDetails,
  type MailSettings, type MailTLS, type SavedMail,
} from '@/lib/teamMailSettings'
import WorkspaceIcon from '../WorkspaceIcon'

const endpoint = '/api/team-mail'
type Operation = 'load' | 'save' | 'probe' | 'verify' | 'selfTest' | 'receipt'
type Feedback = {error?: boolean; message: string; source?: Operation}
type Props = {onSaved?: () => void; onClose?: () => void}

function editable({settings, defaultSender}: MailDetails): MailSettings {
  if (!settings) return {
    sender: defaultSender, username: '', host: '', port: 465, tls: 'implicit',
    public_url: window.location.origin, imap: null,
  }
  const {sender, username, host, port, tls, public_url, imap} = settings
  return {sender, username, host, port, tls, public_url, imap}
}

function ServerFields({kind, value, change}: {
  kind: 'SMTP' | 'IMAP'; value: MailConnection; change: (v: Partial<MailConnection>) => void
}) {
  const prefix = kind === 'SMTP' ? '' : 'imap_'
  const ports = kind === 'SMTP' ? {implicit:465, starttls:587} : {implicit:993, starttls:143}
  return <div className="mail-hosts">
    <label>{kind} 服务器
      <input name={prefix+'host'} value={value.host} onChange={e=>change({host:e.target.value})}
        required spellCheck={false} autoCapitalize="none" maxLength={253} placeholder={kind.toLowerCase()+'.example.com'}/>
    </label>
    <label>端口
      <input name={prefix+'port'} type="number" aria-label={kind+' 端口'} min={1} max={65535} required
        value={value.port || ''} onChange={e=>change({port:Number(e.target.value)})}/>
    </label>
    <label>加密方式
      <select name={prefix+'tls'} aria-label={kind+' 加密方式'} value={value.tls} onChange={e=>{
        const tls = e.target.value as MailTLS
        change({tls, port:value.port === ports[value.tls] ? ports[tls] : value.port})
      }}>
        <option value="implicit">TLS（直连）</option><option value="starttls">STARTTLS</option>
      </select>
    </label>
  </div>
}

export default function TeamMailSettings({onSaved, onClose}: Props) {
  const [details, setDetails] = useState<MailDetails>()
  const [draft, setDraft] = useState<MailSettings>()
  const [busy, setBusy] = useState<Operation | null>('load')
  const [feedback, setFeedback] = useState<Feedback>()
  const [retry, setRetry] = useState(0)
  const [hasPassword, setHasPassword] = useState(false)
  const [cooldown, setCooldown] = useState(0)
  const form = useRef<HTMLFormElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const confirm = useRef<HTMLDialogElement>(null)
  const diagnostics = useRef<HTMLElement>(null)
  const inFlight = useRef(false)
  const saved = details?.settings ?? null
  const test = saved?.test

  useEffect(()=>{
    const abort = new AbortController()
    setBusy('load')
    setFeedback(undefined)
    teamRequest<MailDetails>(endpoint+'?defaults=1', {cache:'no-store', signal:abort.signal})
      .then(data=>{
        if (abort.signal.aborted) return
        setDetails(data)
        setDraft(editable(data))
      })
      .catch(e=>{if (!abort.signal.aborted) setFeedback({error:true, message:e.message})})
      .finally(()=>{if (!abort.signal.aborted) setBusy(null)})
    return ()=>abort.abort()
  },[retry])

  useEffect(()=>{
    if (!test) { setCooldown(0); return }
    const end = Math.min(Date.parse(test.at), Date.now()) + 30_000
    function update() {
      const seconds = Math.max(0, Math.min(30, Math.ceil((end-Date.now())/1000)))
      setCooldown(seconds)
      if (!seconds) window.clearInterval(timer)
    }
    const timer = window.setInterval(update, 1000)
    update()
    return ()=>window.clearInterval(timer)
  },[test])

  if (!draft || !details) return <div className="team-editor mail-editor mail-loading">
    {feedback?.error ? <><p role="alert">{feedback.message}</p>
      <button type="button" onClick={()=>setRetry(n=>n+1)}>重新加载</button></> : <p role="status">正在读取邮箱设置…</p>}
  </div>

  const login = draft.username.trim() || draft.sender.trim()
  const values: MailSettings = {...draft, username:login, imap:draft.imap
    ? {...draft.imap, username:draft.imap.username.trim() || login} : null}
  const requirePassword = needsMailPassword(saved, values)
  const modified = hasPassword || !saved || requirePassword || !!draft.imap !== !!saved.imap ||
    draft.sender !== saved.sender || draft.public_url !== saved.public_url
  const locked = !!busy
  const scope = {workspace:details.workspace, revision:saved?.revision ?? null}

  function change(patch: Partial<MailSettings>) {
    setDraft(previous=>previous && {...previous,...patch})
    setFeedback(undefined)
  }
  function clearPassword() {
    if (password.current) password.current.value=''
    setHasPassword(false)
  }
  function resetChanges() {
    clearPassword()
    setDraft(editable(details!))
    setFeedback(undefined)
  }
  async function execute(operation: Operation) {
    if (inFlight.current || locked || !details) return
    if (operation === 'probe' && !form.current?.reportValidity()) return
    inFlight.current = true
    setBusy(operation)
    setFeedback(undefined)
    let submitted = false
    try {
      if (operation === 'save' || operation === 'probe') {
        const response = await postTeam<SavedMail | true>(endpoint, {
          action:operation, ...scope, ...values, password:password.current?.value || '',
        })
        if (operation === 'save') {
          if (response === true) throw new Error('请刷新页面核对已保存的设置')
          const next = {...details, settings:response}
          clearPassword()
          setDetails(next)
          setDraft(editable(next))
          setFeedback({source:operation,message:'设置已保存'})
          onSaved?.()
        } else {
          setFeedback({source:operation,message:(draft?.imap?'SMTP 和 IMAP':'SMTP')+' 登录成功，未保存或发信。'})
        }
        return
      }
      if (operation === 'verify') {
        await postTeam(endpoint, {action:'verify', ...scope})
        setFeedback({source:operation,message:(saved?.imap?'SMTP 和 IMAP':'SMTP')+' 连接和登录成功'})
        return
      }
      if (!saved) return
      let current = saved
      if (operation === 'selfTest') {
        current = await postTeam<SavedMail>(endpoint, {action:'selfTest', ...scope, confirmSender:saved.sender})
        submitted = true
        setDetails({...details, settings:current})
        setFeedback({source:operation,message:'发件服务器已接受测试邮件，请查看收件箱。'})
      }
      if (current.imap && current.test) {
        setBusy('receipt')
        current = await postTeam<SavedMail>(endpoint, {action:'receipt', ...scope, testId:current.test.id})
        setDetails({...details, settings:current})
        setFeedback({source:operation,message:current.test?.state==='received'
          ? '已在收件箱找到本次测试邮件。'
          : '收件箱暂未查到这封邮件，稍后可再次核对，无需重发。'})
      }
    } catch (e) {
      const prefix = submitted ? '测试邮件已提交，' : operation === 'save' ? '未能确认保存。' : ''
      setFeedback({source:operation, error:true, message:prefix+(e as Error).message})
    } finally {
      setBusy(null)
      inFlight.current=false
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    if (modified) void execute('save')
  }
  const canCheck = test && saved?.imap && (test.state==='accepted' || test.state==='uncertain')
  const testLabel = {submitting:'等待服务器确认', accepted:'发件服务器已接受', received:'已到达收件箱', uncertain:'未确认提交'}
  function result(...operations: Operation[]) {
    if (busy || !feedback?.source || !operations.includes(feedback.source)) return null
    return <p role={feedback.error?'alert':'status'} className="mail-feedback">{feedback.message}</p>
  }
  return <section className="team-editor mail-editor" aria-label="团队邮箱设置">
    <div className="mail-layout">
      <form className="mail-config" ref={form} onSubmit={submit} method="post" autoComplete="off">
        <header className="mail-heading">
          <span className="mail-emblem"><WorkspaceIcon name="mail" size={21}/></span>
          <div><h3>团队邮箱</h3><p>用于发送当前工作区的成员邀请和账号激活链接</p></div>
          <span className="mail-state" data-ready={!!saved&&!modified}>{!saved?'待配置 SMTP':modified?'未保存':'已配置'}</span>
          <button className="mail-shortcut" type="button" onClick={()=>{
            diagnostics.current?.focus({preventScroll:true})
            diagnostics.current?.scrollIntoView({block:'start'})
          }}>去测试<WorkspaceIcon name="down" size={13}/></button>
          {onClose&&<button className="mail-close" type="button" disabled={locked} aria-label="关闭邮箱设置" onClick={onClose}><WorkspaceIcon name="close"/></button>}
        </header>
        <fieldset disabled={locked} className="mail-fields">
          <div className="mail-pair">
            <label>发件邮箱
              <input type="email" name="sender" required value={draft.sender} maxLength={254} autoCapitalize="none" spellCheck={false}
                placeholder="name@example.com" onChange={e=>change({sender:e.target.value})}/>
            </label>
            <label>SMTP 登录名
              <input name="username" value={draft.username} maxLength={254} autoCapitalize="none" spellCheck={false}
                placeholder={draft.sender || '默认使用完整发件邮箱'} onChange={e=>change({username:e.target.value})}/>
            </label>
          </div>
          <ServerFields kind="SMTP" value={draft} change={change}/>
          <label>邮箱密码或授权码
            <input ref={password} type="password" autoComplete="new-password" required={requirePassword} name="password" maxLength={1024}
              onChange={e=>{setHasPassword(!!e.target.value); setFeedback(undefined)}}
              placeholder={requirePassword?'请输入密码或客户端授权码':'已加密保存，留空沿用原密码'}/>
          </label>
          {requirePassword && saved && <p className="mail-hint">收发信服务器或登录名有变化，请重新输入密码。</p>}
          {!window.isSecureContext && <p className="mail-http"><WorkspaceIcon name="lock" size={15}/>当前页面使用 HTTP。更换密码时请通过 HTTPS 或 SSH 隧道访问。</p>}
        </fieldset>
        <fieldset disabled={locked} className="mail-fields">
          <label className="mail-toggle">
            <span><strong>IMAP 收件核验</strong><small>只读查找本次测试邮件，不改变已读状态</small></span>
            <input type="checkbox" name="enableImap" role="switch" aria-label="启用 IMAP 收件核验"
              checked={!!draft.imap} onChange={e=>change({imap:e.target.checked ? saved?.imap ??
                {host:'',port:993,tls:'implicit',username:''} : null})}/>
          </label>
          {draft.imap && <>
            <ServerFields kind="IMAP" value={draft.imap} change={patch=>change({imap:{...draft.imap!,...patch}})}/>
            <label>IMAP 登录名
              <input name="imap_username" maxLength={254} value={draft.imap.username} autoCapitalize="none" spellCheck={false}
                placeholder={login || '默认使用 SMTP 登录名'} onChange={e=>change({imap:{...draft.imap!,username:e.target.value}})}/>
              <small>与 SMTP 共用密码或授权码</small>
            </label>
          </>}
        </fieldset>
        <fieldset disabled={locked} className="mail-fields">
          <label>邀请链接的网站地址
            <input name="public_url" type="url" required placeholder="https://gantt.example.com"
              value={draft.public_url} onChange={e=>change({public_url:e.target.value})}/>
            <small>填写受邀成员能访问的站点地址，系统自动附上激活路径。</small>
          </label>
        </fieldset>
        <div className="mail-save-footer">
          <div className="mail-actions">
            <button className="mail-button primary" type="submit" disabled={locked || !modified}>
              {busy==='save'?'验证并保存中…':'保存邮箱设置'}
            </button>
            {modified&&<button type="button" className="mail-button" disabled={locked} onClick={resetChanges}>撤销修改</button>}
            <small>保存前会验证登录，不发送邮件。</small>
          </div>
          {result('save')}
        </div>
      </form>
      <aside className="mail-diagnostics" ref={diagnostics} tabIndex={-1} aria-label="邮箱测试">
        <h3>连接与投递测试</h3>
        <div className="mail-diagnostic">
          <strong><WorkspaceIcon name="link" size={17}/>连接测试</strong>
          <p>{draft.imap?'验证 SMTP 登录和 IMAP 只读访问。':'仅验证 SMTP 登录，不会发送邮件。'}</p>
          <button type="button" className="mail-button" disabled={locked}
            onClick={()=>void execute(modified?'probe':'verify')}>
            {busy==='probe'||busy==='verify'?'正在验证…':modified?'测试当前配置':'测试已保存的连接'}
          </button>
          {result('probe','verify')}
        </div>
        <div className="mail-diagnostic">
          <strong><WorkspaceIcon name="mail" size={17}/>自发自收</strong>
          {saved && <span className="mail-address" title={saved.sender}>{saved.sender}</span>}
          <p>{modified?'请先保存设置，再向发件邮箱发送测试邮件。':'只发给上方邮箱，不含项目数据或邀请链接。'}</p>
          <button type="button" className="mail-button" disabled={locked || !saved || modified || cooldown>0}
            onClick={()=>confirm.current?.showModal()}>
            {busy==='selfTest'?'正在提交…':cooldown ? '稍后可重发（'+cooldown+' 秒）':'发送测试邮件'}
          </button>
          {test&&<div className="mail-receipt" data-received={test.state==='received'}>
            <strong>{busy==='receipt'?'正在核对收件箱…':testLabel[test.state]}</strong>
            <small>编号 {mailTestLabel(test.id)} · {new Date(test.at).toLocaleString('zh-CN',{hour12:false})}</small>
            {canCheck&&<button type="button" className="mail-recheck" disabled={locked||modified}
              onClick={()=>void execute('receipt')}>再次核对收件箱</button>}
          </div>}
          {result('selfTest','receipt')}
        </div>
      </aside>
    </div>
    <dialog ref={confirm} className="mail-confirm" aria-labelledby="mail-confirm-heading">
      <h3 id="mail-confirm-heading">发送测试邮件</h3>
      <p>向 <strong>{saved?.sender}</strong> 发送一封测试邮件。{saved?.imap?'提交成功后会自动核对收件箱。':''}</p>
      <div>
        <button type="button" autoFocus className="mail-button" onClick={()=>confirm.current?.close()}>取消</button>
        <button type="button" className="mail-button primary" disabled={locked||modified||!saved||cooldown>0}
          onClick={()=>{confirm.current?.close();void execute('selfTest')}}>确认发送</button>
      </div>
    </dialog>
  </section>
}
