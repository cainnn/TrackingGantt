'use client'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { measureScrollAxis, type ScrollAxis } from '@/lib/ganttViewport'

export function useGanttViewport(left: RefObject<HTMLDivElement | null>, right: RefObject<HTMLDivElement | null>) {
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
      if (y.position !== grid.scrollTop) grid.scrollTop = chart.scrollTop = y.position
      const next = { top: y.position, left: x.position,
        height: Math.max(y.size, chart.clientHeight), width: x.size }
      setViewport(previous => Object.keys(next).every(key => next[key as keyof typeof next] === previous[key as keyof typeof next]) ? previous : next)
    })
  }, [left, right])
  useEffect(() => {
    const observer = new ResizeObserver(measureViewport)
    if (left.current) observer.observe(left.current)
    if (right.current) observer.observe(right.current)
    measureViewport()
    return () => { observer.disconnect(); if (pending.current != null) cancelAnimationFrame(pending.current); pending.current = null }
  }, [left, right, measureViewport])
  return { viewport, measureViewport }
}
