import {spawn} from 'node:child_process'
import {createCipheriv,createDecipheriv,hkdfSync,randomBytes} from 'node:crypto'
import path from 'node:path'
import {InputError} from './teamApi'

function key(team:string){
  const secret=process.env.TEAM_MAIL_KEY||process.env.JWT_SECRET
  if(!secret) throw new InputError('服务端缺少邮箱加密密钥',503)
  return Buffer.from(hkdfSync('sha256',secret,team,'team-smtp-password-v1',32))
}
export function sealPassword(value:string,team:string){
  const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key(team),nonce)
  const encrypted=Buffer.concat([cipher.update(value,'utf8'),cipher.final()])
  return Buffer.concat([nonce,cipher.getAuthTag(),encrypted]).toString('base64')
}
export function openPassword(value:string,team:string){
  const bytes=Buffer.from(value,'base64'),cipher=createDecipheriv('aes-256-gcm',key(team),bytes.subarray(0,12))
  cipher.setAuthTag(bytes.subarray(12,28))
  return Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString('utf8')
}
export function smtpRequest(payload:Record<string,unknown>){
  return new Promise<void>((resolve,reject)=>{
    const fail=()=>reject(new InputError('SMTP 操作失败，请检查服务器、端口、TLS 和账号凭据',502))
    const child=spawn('python3',[path.join(process.cwd(),'scripts/team-smtp.py')],{stdio:['pipe','ignore','ignore'],timeout:20000})
    child.once('error',fail);child.stdin.once('error',fail)
    child.once('close',code=>code===0?resolve():fail())
    child.stdin.end(JSON.stringify(payload))
  })
}
