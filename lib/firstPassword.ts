/** Shared project logins and the public demo are managed centrally. */
export function canManageOwnPassword(username:string,viewProjectId?:string|null) {
  return !viewProjectId && username.trim().toLowerCase()!=='view'
}

/** Used for voluntary changes and accounts with an explicit reset request. */
export function firstPasswordError(username:string,current:string,value:unknown) {
  if(typeof value!=='string'||Array.from(value.trim()).length<12)
    return '新密码至少需要 12 个字符'
  if(value.includes('\0')||new TextEncoder().encode(value).length>72)
    return '新密码不能包含空字符，且最长 72 个 UTF-8 字节'
  const normalized=value.normalize('NFKC').trim().toLowerCase()
  const name=username.normalize('NFKC').trim().toLowerCase()
  if([current.normalize('NFKC').trim().toLowerCase(),name].includes(normalized))
    return '请设置与用户名和当前密码不同的新密码'
  return null
}
