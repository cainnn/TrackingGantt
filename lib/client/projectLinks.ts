import { toast } from 'sonner'

export async function copyText(text: string, container?: HTMLElement | null): Promise<boolean> {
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
  // Keep focus inside an open share panel during the legacy clipboard fallback.
  const previous = document.activeElement
  const host = container ?? document.body
  host.appendChild(input)
  input.select()
  let copied = false
  try { copied = document.execCommand('copy') } catch { /* manual copy below */ }
  input.remove()
  if (container && previous instanceof HTMLElement && container.contains(previous)) previous.focus({ preventScroll: true })
  return copied
}

// A project URL points to the saved plan. Never forward a task, invite code or other query string.
export async function copyProjectLink(projectId: string) {
  const url = new URL('/projects/' + encodeURIComponent(projectId), window.location.origin).href
  if (await copyText(url)) toast.success('已复制项目链接，只有拥有项目权限的成员可以打开。')
  else window.prompt('请复制项目链接，只有拥有项目权限的成员可以打开。', url)
}
