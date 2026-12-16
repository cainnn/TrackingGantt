import {randomUUID} from 'node:crypto'
import pool from '../db'
import {needsMailPassword, type MailConnection, type MailSettings, type MailTest, type SavedMail} from '../teamMailSettings'
import {InputError, label} from './teamApi'
import {emailAddress} from './teamInvites'
import {openPassword, sealPassword, smtpRequest} from './teamMail'

type Row = Omit<MailSettings, 'imap'> & {
  revision: string
  imap_host: string | null
  imap_port: number
  imap_username: string
  imap_tls: MailConnection['tls']
  test_id: string | null
  test_at: Date
  test_state: MailTest['state']
}
type PrivateRow = Row & {secret: string}
type RequestData = Record<string, unknown>

// Use a whitelist for reads and write responses. Never serialize a database row.
export function publicMailSettings(row: Row): SavedMail {
  return {
    sender: row.sender, username: row.username, host: row.host, port: row.port,
    tls: row.tls, public_url: row.public_url, revision: row.revision,
    imap: row.imap_host ? {
      host: row.imap_host, port: row.imap_port, tls: row.imap_tls, username: row.imap_username,
    } : null,
    test: row.test_id ? {id: row.test_id, at: row.test_at.toISOString(), state: row.test_state} : null,
  }
}

function connection(data: RequestData, protocol: 'SMTP' | 'IMAP', fallback: string): MailConnection {
  const host = label(data.host, 253).toLowerCase()
  const username = data.username === '' || data.username == null ? fallback : label(data.username, 254)
  const {port, tls} = data
  if (!host.split('.').every(part=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)) ||
      typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535 ||
      (tls !== 'implicit' && tls !== 'starttls') || /[\r\n]/.test(username)) {
    throw new InputError(protocol + ' 服务器、端口、登录名或加密方式无效')
  }
  return {host, port, tls, username}
}

function parseDraft(data: RequestData, saved: PrivateRow | undefined) {
  const sender = label(data.sender, 254)
  if (!emailAddress(sender)) throw new InputError('请填写有效的发件邮箱')
  const smtp = connection(data, 'SMTP', sender)
  const url = typeof data.public_url === 'string' && URL.canParse(data.public_url) ? new URL(data.public_url) : null
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new InputError('请输入有效的网站公开地址')
  }
  if (data.imap != null && (typeof data.imap !== 'object' || Array.isArray(data.imap))) {
    throw new InputError('IMAP 设置无效')
  }
  if (saved?.imap_host && data.imap === undefined) throw new InputError('收件设置已更新，请刷新后再修改', 409)
  const imap = data.imap ? connection(data.imap as RequestData, 'IMAP', smtp.username) : null
  const settings: MailSettings = {...smtp, sender, public_url: url.origin, imap}
  const {password} = data
  if (typeof password !== 'string' || password.length > 1024 || /[\r\n\0]/.test(password)) {
    throw new InputError('邮箱密码无效')
  }
  if (!password && needsMailPassword(saved ? publicMailSettings(saved) : null, settings)) {
    throw new InputError('首次设置或更换收发信服务器、端口、加密方式、登录名时，请重新输入密码或授权码')
  }
  return {settings, password}
}

async function verify(settings: MailSettings, password: string) {
  const {host, port, tls, sender, username, imap} = settings
  await smtpRequest({host, port, tls, sender, username, password})
  if (imap) await smtpRequest({...imap, imap: true, password})
}

function changed(): never {
  throw new InputError('邮箱设置已更改，请刷新后重试', 409)
}

async function save(team: string, settings: MailSettings, secret: string, revision: string | null) {
  const {sender, username, host, port, tls, public_url, imap} = settings
  const values = [team, sender, username, host, port, tls, public_url, secret,
    imap?.host ?? null, imap?.port ?? null, imap?.tls ?? null, imap?.username ?? null]
  const result = revision ? await pool.query(`UPDATE team_mail_settings
    SET sender=$2, username=$3, host=$4, port=$5, tls=$6, public_url=$7, secret=$8,
      imap_host=$9, imap_port=$10, imap_tls=$11, imap_username=$12,
      revision=gen_random_uuid(), test_id=NULL, test_at=NULL, test_state=NULL
    WHERE team_id=$1 AND revision=$13 RETURNING *`, [...values, revision])
    : await pool.query(`INSERT INTO team_mail_settings
        (team_id,sender,username,host,port,tls,public_url,secret,imap_host,imap_port,imap_tls,imap_username)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(team_id) DO NOTHING RETURNING *`, values)
  if (!result.rowCount) changed()
  return publicMailSettings(result.rows[0])
}

async function sendSelfTest(team: string, saved: PrivateRow) {
  const {sender, host, port, tls, username, revision} = saved
  const password = openPassword(saved.secret, team)
  const testId = randomUUID()
  // Claim the attempt before talking to SMTP so double-clicks and concurrent tabs cannot both deliver.
  const claimed = await pool.query(`UPDATE team_mail_settings SET test_id=$3, test_at=now(), test_state='submitting'
    WHERE team_id=$1 AND revision=$2 AND (test_at IS NULL OR test_at < now() - interval '30 seconds')`,
    [team, revision, testId])
  if (!claimed.rowCount) throw new InputError('刚刚已提交测试或配置已更改，请刷新并稍后重试', 409)
  try {
    await smtpRequest({sender, host, port, tls, username, password, testId})
  } catch (error) {
    await pool.query("UPDATE team_mail_settings SET test_state='uncertain' WHERE team_id=$1 AND test_id=$2", [team, testId])
    throw error
  }
  const result = await pool.query(`UPDATE team_mail_settings SET test_state='accepted'
    WHERE team_id=$1 AND test_id=$2 RETURNING *`, [team, testId])
  if (!result.rowCount) throw new InputError('测试邮件已提交，但设置已更新，请刷新后检查收件箱', 409)
  return publicMailSettings(result.rows[0])
}

async function checkReceipt(team: string, saved: PrivateRow, requestedId: unknown) {
  const {imap, test, sender} = publicMailSettings(saved)
  if (!imap) throw new InputError('请先启用 IMAP 收件核验')
  if (!test || test.id !== requestedId) throw new InputError('测试记录已更新，请刷新后查看', 409)
  if (test.state === 'received') return publicMailSettings(saved)
  if (test.state === 'submitting') throw new InputError('测试邮件仍在提交，请稍后查看', 409)
  const result = await smtpRequest({...imap, imap: true, testId: test.id, sender, password: openPassword(saved.secret, team)})
  if (result === 'pending') return publicMailSettings(saved)
  const updated = await pool.query(`UPDATE team_mail_settings SET test_state='received'
    WHERE team_id=$1 AND test_id=$2 RETURNING *`, [team, test.id])
  if (!updated.rowCount) changed()
  return publicMailSettings(updated.rows[0])
}

// Called only after checking the current platform role and workspace in the route.
export async function mailAdminAction(team: string, data: RequestData, saved: PrivateRow | undefined) {
  if (data.workspace !== undefined && data.workspace !== team) changed()
  if (data.revision !== undefined && data.revision !== (saved?.revision ?? null)) changed()
  if (data.action === 'save' && data.revision === undefined && (saved?.imap_host || data.imap)) changed()
  if (data.action === 'save' || data.action === 'probe') {
    const {settings, password} = parseDraft(data, saved)
    // Older SMTP-only API clients save first and verify separately. The versioned
    // editor always validates the candidate before it can replace a working setup.
    if (data.action === 'probe' || data.revision !== undefined) {
      await verify(settings, password || openPassword(saved!.secret, team))
    }
    if (data.action === 'probe') return true
    const value = await save(team, settings, password ? sealPassword(password, team) : saved!.secret, saved?.revision ?? null)
    return data.revision === undefined ? true : value
  }
  if (!saved) throw new InputError('请先配置团队发件邮箱', 409)
  if (data.action === 'verify') {
    await verify(publicMailSettings(saved), openPassword(saved.secret, team))
    return true
  }
  if (data.revision !== saved.revision) changed()
  if (data.action === 'selfTest') {
    if (data.confirmSender !== saved.sender || 'recipient' in data || 'to' in data) {
      throw new InputError('只能向已保存的发件邮箱发送测试邮件')
    }
    return sendSelfTest(team, saved)
  }
  if (data.action === 'receipt') return checkReceipt(team, saved, data.testId)
  throw new InputError('未知操作')
}
