import { toast } from 'sonner'

export async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch { /* fall through for HTTP or denied clipboard permission */ }
  }

  const input = document.createElement('textarea')
  input.value = text
  input.setAttribute('readonly', '')
  input.style.position = 'fixed'
  input.style.opacity = '0'
  document.body.appendChild(input)
  input.select()
  let copied = false
  try { copied = document.execCommand('copy') } catch { /* manual copy below */ }
  document.body.removeChild(input)
  return copied
}

// A project URL points to the saved plan. Never forward a task, invite code or other query string.
export async function copyProjectLink(projectId: string) {
  const url = new URL('/projects/' + encodeURIComponent(projectId), window.location.origin).href
  if (await copyText(url)) toast.success('已复制项目链接，只有拥有项目权限的成员可以打开。')
  else window.prompt('请复制项目链接，只有拥有项目权限的成员可以打开。', url)
}
