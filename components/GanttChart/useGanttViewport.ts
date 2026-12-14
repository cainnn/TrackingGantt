'use client'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { measureScrollAxis, type ScrollAxis } from '@/lib/ganttViewport'

export function useGanttViewport(left: RefObject<HTMLDivElement | null>, right: RefObject<HTMLDivElement | null>,
  header: RefObject<HTMLDivElement | null>, zoom: number, restoreId?: number) {
  const [viewport, setViewport] = useState({ top: 0, left: 0, height: 800, width: 1200 })
  const pending = useRef<number | null>(null)
  const scroll = useRef<{ x: ScrollAxis; y: ScrollAxis } | null>(null)
  const measureViewport = useCallback(() => {
    if (pending.current != null) return
    pending.current = requestAnimationFrame(() => {
      pending.current = null
      const grid = left.current, chart = right.current
      if (!grid || !chart) return
      const x = measureScrollAxis(scroll.current?.x, chart.scrollLeft, chart.clientWidth, chart.scrollWidth)
      const y = measureScrollAxis(scroll.current?.y, grid.scrollTop, grid.clientHeight, grid.scrollHeight)
      scroll.current = { x, y }
      if (x.position !== chart.scrollLeft) chart.scrollLeft = x.position
      if (header.current && header.current.scrollLeft !== chart.scrollLeft) header.current.scrollLeft = chart.scrollLeft
      if (y.position !== grid.scrollTop) grid.scrollTop = chart.scrollTop = y.position
      const next = { top: y.position, left: x.position,
        height: Math.max(y.size, chart.clientHeight), width: x.size }
      setViewport(previous => Object.keys(next).every(key => next[key as keyof typeof next] === previous[key as keyof typeof next]) ? previous : next)
    })
  }, [left, right, header])
  const lastZoom = useRef({ zoom, restoreId })
  useLayoutEffect(() => {
    const previous = lastZoom.current
    lastZoom.current = { zoom, restoreId }
    // Fullscreen resizes retain offsets. A zoom keeps the top row and center
    // date instead. A restored personal layout supplies its own scroll target.
    const chart = right.current
    if (previous.zoom === zoom || previous.restoreId !== restoreId || !chart || !scroll.current) return
    const x = measureScrollAxis(scroll.current.x, chart.scrollLeft, chart.clientWidth, chart.scrollWidth, true)
    scroll.current.x = x
    chart.scrollLeft = x.position
    if (header.current) header.current.scrollLeft = chart.scrollLeft
    measureViewport()
  }, [zoom, restoreId, right, header, measureViewport])
  useEffect(() => {
    const observer = new ResizeObserver(measureViewport)
    if (left.current) observer.observe(left.current)
    if (right.current) observer.observe(right.current)
    measureViewport()
    return () => { observer.disconnect(); if (pending.current != null) cancelAnimationFrame(pending.current); pending.current = null }
  }, [left, right, measureViewport])
  return { viewport, measureViewport }
}
