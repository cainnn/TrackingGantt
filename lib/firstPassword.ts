/** Shared by the login form and the transaction that replaces a starter password. */
export function firstPasswordError(username:string,initial:string,value:unknown) {
  if(typeof value!=='string'||Array.from(value.trim()).length<12)
    return '新密码至少需要 12 个字符'
  if(value.includes('\0')||new TextEncoder().encode(value).length>72)
    return '新密码不能包含空字符，且最长 72 个 UTF-8 字节'
  const normalized=value.normalize('NFKC').trim().toLowerCase()
  const name=username.normalize('NFKC').trim().toLowerCase()
  if([initial.normalize('NFKC').trim().toLowerCase(),name].includes(normalized))
    return '请设置与用户名和初始密码不同的新密码'
  return null
}
