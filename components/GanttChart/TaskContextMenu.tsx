'use client'
import {useLayoutEffect,useRef,useState} from 'react'
import {createPortal} from 'react-dom'

const symbols={
  settings:'M3 6h14M3 14h14M7 3v6m6 2v6',add:'M10 3v14M3 10h14',child:'M4 3v8h11m-4-4 4 4-4 4',
  milestone:'m10 2 6 8-6 8-6-8z',copy:'M7 6h9v11H7zM4 14H3V3h10v1',paste:'M7 4H4v13h12V4h-3M7 2h6v4H7z',
  indent:'M3 4h14M3 16h14M8 10h9M3 7l3 3-3 3',outdent:'M3 4h14M3 16h14M8 10h9M6 7l-3 3 3 3',
  link:'m8 12 4-4m-5 2-2 2a3 3 0 0 0 4 4l3-3m-4-6 3-3a3 3 0 0 1 4 4l-2 2',
  color:'M10 2s-6 6-6 10a6 6 0 0 0 12 0c0-4-6-10-6-10z',delete:'M3 5h14M7 5V3h6v2M5 6l1 11h8l1-11',
  more:'M4 10h1m4 0h1m4 0h1',back:'m11 4-6 6 6 6',
}
export interface TaskCommand {
  id?: string
  label: string
  icon: keyof typeof symbols
  run?: () => void
  children?: TaskCommand[]
  disabled?: boolean
  danger?: boolean
  swatch?: string
  pickColor?: { initial: string; apply: (color: string) => void }
}

interface Props {
  x: number
  y: number
  taskName: string
  groups: TaskCommand[][]
  onClose: () => void
}

export default function TaskContextMenu({ x, y, taskName, groups, onClose }: Props) {
  const [submenu, setSubmenu] = useState<string | null>(null)
  const [picker, setPicker] = useState<TaskCommand['pickColor']>()
  const [color, setColor] = useState('')
  const element = useRef<HTMLDivElement>(null)
  const rows = groups.flat().find(item => item.label === submenu)?.children

  useLayoutEffect(() => {
    const menu = element.current!
    function position() {
      menu.style.left = Math.max(6, Math.min(x, window.innerWidth - menu.offsetWidth - 6)) + 'px'
      menu.style.top = Math.max(6, Math.min(y, window.innerHeight - menu.offsetHeight - 6)) + 'px'
    }
    position()
    menu.scrollTop = 0
    menu.querySelector<HTMLElement>(picker ? 'input' : 'button:not(:disabled)')?.focus({ preventScroll: true })
    window.addEventListener('resize', position)
    return () => window.removeEventListener('resize', position)
  }, [x, y, submenu, picker])

  function goBack() {
    if (picker) setPicker(undefined)
    else if (submenu) setSubmenu(null)
    else onClose()
  }
  function activate(item: TaskCommand) {
    if (item.children) setSubmenu(item.label)
    else if (item.pickColor) {
      setColor(item.pickColor.initial)
      setPicker(item.pickColor)
    } else item.run?.()
  }
  const back: TaskCommand = { label: '返回', icon: 'back', run: goBack }
  const title = picker ? '自定义颜色' : submenu ?? taskName
  return createPortal(
    <div className="gantt-task-menu" ref={element} data-task-context-menu role={picker ? 'dialog' : 'menu'}
      aria-label={picker ? title : submenu ?? '任务操作菜单'}
      onClick={e => e.stopPropagation()} onContextMenu={e => e.preventDefault()}
      onKeyDown={e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); goBack(); return }
        if (picker) return
        const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement)
        switch (e.key) {
          case 'ArrowDown':
          case 'ArrowUp':
            buttons[(i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
            break
          case 'ArrowRight':
            if (!buttons[i]?.hasAttribute('aria-haspopup')) return
            buttons[i].click()
            break
          case 'ArrowLeft': goBack(); break
          case 'Tab': onClose(); return
          default: return
        }
        e.preventDefault()
        e.stopPropagation()
      }}>
      <header title={title}>{title}</header>
      {picker ? <form className="task-color-form" onSubmit={e => { e.preventDefault(); picker.apply(color) }}>
        <label>颜色<input type="color" value={/^#[a-f0-9]{6}$/i.test(color) ? color : picker.initial}
          onChange={e => setColor(e.target.value)} /></label>
        <label>HEX<input required pattern="#[0-9a-fA-F]{6}" value={color} maxLength={7} onChange={e => setColor(e.target.value)} /></label>
        <footer><button type="button" onClick={goBack}>返回</button><button type="submit">应用</button></footer>
      </form> : (rows ? [[back], rows] : groups).filter(group => group.length).map((group, i) =>
        <div role="group" key={i}>{group.map(item =>
          <button type="button" role="menuitem" key={item.id ?? item.label} disabled={item.disabled}
            data-danger={item.danger || undefined} aria-haspopup={item.children ? 'menu' : item.pickColor ? 'dialog' : undefined}
            onClick={() => activate(item)}>
            {item.swatch ? <i style={{ backgroundColor: item.swatch }} /> :
              <svg aria-hidden="true" viewBox="0 0 20 20"><path d={symbols[item.icon]} /></svg>}
            <span>{item.label}</span>{(item.children || item.pickColor) && <b aria-hidden="true">›</b>}
          </button>)}</div>)}
    </div>, document.body)
}
