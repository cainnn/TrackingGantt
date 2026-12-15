'use client'
import {useEffect,useState} from 'react'
import {teamRequest,postTeam} from '@/lib/client/teamRequest'
type Settings={sender:string;username:string;host:string;port:number;tls:string;public_url:string}
export default function TeamMailSettings({onSaved}:{onSaved:()=>void}){
  const [sender,setSender]=useState('')
  const [settings,setSettings]=useState<Settings|null>(),[busy,setBusy]=useState(false),[message,setMessage]=useState('')
  useEffect(()=>{let alive=true;teamRequest<{settings:Settings|null;defaultSender:string}>('/api/team-mail?defaults=1').then(s=>{if(alive){setSettings(s.settings);setSender(s.settings?.sender||s.defaultSender)}}).catch(e=>alive&&setMessage(e.message));return()=>{alive=false}},[])
  async function act(action:string,values?:Settings&{password:string}){
    setBusy(true);setMessage('')
    try{await postTeam('/api/team-mail',{action,...values});if(values){const {sender,username,host,port,tls,public_url}=values;setSettings({sender,username,host,port,tls,public_url});onSaved()}
      setMessage(action==='save'?'设置已保存':'SMTP 连接和登录成功')
    }catch(e){setMessage((e as Error).message)}finally{setBusy(false)}
  }
  return <div className="team-editor mail-editor">{settings!==undefined&&<form onSubmit={e=>{
    e.preventDefault();const form=e.currentTarget,d=new FormData(form);const text=(name:string)=>String(d.get(name)??'')
    void act('save',{sender:text('sender'),username:text('username')||text('sender'),host:text('host'),port:Number(d.get('port')),tls:text('tls'),public_url:text('public_url'),password:text('password')})
    form.querySelector<HTMLInputElement>('[name=password]')!.value=''
  }}><h3>团队发件邮箱</h3>
    <p className="mail-state">{settings?'发件邮箱已配置，点击测试可验证 SMTP 登录。':'待配置 SMTP · 暂时可复制邀请链接，系统不会尝试投递邮件。'}</p>
    <label>发件邮箱<input required name="sender" type="email" value={sender} onChange={e=>setSender(e.target.value)}/></label>
    <label>SMTP 登录名<input name="username" defaultValue={settings?.username} placeholder={sender||"默认使用发件邮箱"}/></label>
    <label>邮箱密码或授权码<input type="password" name="password" autoComplete="new-password" placeholder={settings?'留空沿用已保存的密码':''} required={!settings}/></label>
    <label>SMTP 服务器<input name="host" required defaultValue={settings?.host} placeholder="smtp.example.com"/></label>
    <label>端口<input name="port" type="number" required min={1} max={65535} defaultValue={settings?.port??465}/></label>
    <label>连接方式<select name="tls" defaultValue={settings?.tls??'implicit'}><option value="implicit">TLS</option><option value="starttls">STARTTLS</option></select></label>
    <label className="mail-site">邀请链接的网站地址（请填写收件人能访问的地址）<input name="public_url" type="url" required defaultValue={settings?.public_url??window.location.origin}/></label>
    <div className="mail-actions">
      <button type="submit" disabled={busy}>保存邮箱设置</button>
      <button type="button" disabled={busy||!settings} onClick={()=>act('verify')}>测试已保存的连接</button>
    </div>
  </form>}{message&&<p role="status">{message}</p>}</div>
}
