'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

type WebKitDocument = Document & {
  webkitFullscreenElement?: Element | null
  webkitFullscreenEnabled?: boolean
  webkitExitFullscreen?: () => void
}
type WebKitRoot = HTMLElement & { webkitRequestFullscreen?: () => void }

function fullscreenElement() {
  return document.fullscreenElement ?? (document as WebKitDocument).webkitFullscreenElement
}

// Fullscreen the document so that menus, editors and dialogs portalled to
// document.body stay visible. Only release a session started by this project.
async function leaveDocument() {
  const doc = document as WebKitDocument
  if (fullscreenElement() !== doc.documentElement) return
  try {
    await (doc.exitFullscreen ?? doc.webkitExitFullscreen)?.call(doc)
  } catch {
    // The browser may have already exited (Esc, switching tabs or navigation).
  }
}

export function useProjectFullscreen() {
  const [fullscreen, setFullscreen] = useState(false)
  const ownsNative = useRef(false)

  const release = useCallback(() => {
    if (!ownsNative.current) return
    ownsNative.current = false
    void leaveDocument()
  }, [])

  const close = useCallback(() => {
    release()
    setFullscreen(false)
  }, [release])

  const toggleFullscreen = useCallback(async () => {
    if (fullscreen) return close()
    // The in-page layout also works in embedded browsers and on mobile.
    setFullscreen(true)
    const doc = document as WebKitDocument
    const root = doc.documentElement as WebKitRoot
    const request = root.requestFullscreen ?? root.webkitRequestFullscreen
    if (!request || fullscreenElement() || (doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled) === false) return
    ownsNative.current = true
    try {
      await request.call(root)
      if (!ownsNative.current) await leaveDocument()
    } catch {
      // A rejected request leaves the in-page layout and exit button intact.
      ownsNative.current = false
    }
  }, [fullscreen, close])

  useEffect(() => {
    function sync() {
      if (ownsNative.current && !fullscreenElement()) close()
    }
    document.addEventListener('fullscreenchange', sync)
    document.addEventListener('webkitfullscreenchange', sync)
    return () => {
      document.removeEventListener('fullscreenchange', sync)
      document.removeEventListener('webkitfullscreenchange', sync)
      release()
    }
  }, [close, release])

  useEffect(() => {
    if (!fullscreen) return
    // Document-level handlers can unmount a popover before keydown bubbles
    // to window. Remember which layer should handle the original keystroke.
    let nested = false
    function captureEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      nested = !!document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [data-toolbar-row="extra"], [data-gantt-gesture]')
    }
    function onEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || nested || event.defaultPrevented || event.isComposing || event.repeat) return
      close()
    }
    window.addEventListener('keydown', captureEscape, true)
    window.addEventListener('keydown', onEscape)
    return () => {
      window.removeEventListener('keydown', captureEscape, true)
      window.removeEventListener('keydown', onEscape)
    }
  }, [fullscreen, close])

  return { fullscreen, toggleFullscreen }
}
