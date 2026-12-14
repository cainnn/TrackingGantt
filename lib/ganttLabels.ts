type Viewport = { left: number; width: number }

/** Keep the two badges separate without moving either line or its hit target. */
export function dateBadges(status: number | undefined, today: number | undefined, viewport: Viewport) {
  const right = viewport.left + viewport.width
  const fitBadge = (x: number | undefined, width: number) => {
    if (x == null || x < viewport.left || x > right) return x
    return x + width > right ? Math.max(viewport.left, x - width) : x
  }
  const a = fitBadge(status, 66), b = fitBadge(today, 42)
  if (status == null || today == null || a == null || b == null ||
    Math.min(status, today) < viewport.left || Math.max(status, today) > right ||
    b + 44 <= a || a + 68 <= b) return { status: a, today: b }
  // Prefer the side of the earlier date. Keep a small gap even on the same day.
  const first = Math.max(viewport.left, Math.min(right - 110, status < today ? status - 66 : today - 42))
  return status < today ? { status: first, today: first + 68 } : { status: first + 44, today: first }
}

// Estimate the width of a 12px label without forcing DOM measurements during a drag.
// Use a full em for CJK and a conservative width for latin letters and digits.
function advance(char: string) {
  if (char === ' ') return 4
  return /^[a-z0-9.,_:;/-]$/i.test(char) && !/[MW]/.test(char) ? 8 : 12
}

function fit(text: string, width: number, suffix = '') {
  if (width < 12) return ''
  let result = '', used = 0, prefix = ''
  for (const char of text) {
    used += advance(char)
    if (used > width) return prefix ? prefix + '…' : ''
    result += char
    if (used + 12 <= width) prefix = result
  }
  for (const char of suffix) used += advance(char)
  return used <= width ? result + suffix : result
}

/** A partially visible bar uses the visible segment, not its offscreen midpoint.
 * Short bars borrow space outside, leaving room for the dependency elbows. */
export function layoutTaskLabel(
  name: string, x: number, width: number, viewport: Viewport,
  options: { progress?: number; slack?: number; milestone?: boolean; summary?: boolean } = {},
) {
  const end = viewport.left + viewport.width
  const left = Math.max(x, viewport.left)
  const right = Math.min(x + width, end)
  if (left >= right) return null

  const suffix = options.progress == null ? '' : ' · ' + options.progress + '%'
  if (options.summary) {
    return { x: left + 4, anchor: 'start', text: fit(name, end - left - 10, suffix), inside: false } as const
  }
  const space = right - left - 12
  if (!options.milestone && space >= 24) {
    const text = fit(name, space, space >= 160 ? suffix : '')
    if (text === name || text === name + suffix || space >= 100) {
      return { x: (left + right) / 2, anchor: 'middle', text, inside: true } as const
    }
  }

  const before = x - 16
  const after = x + width + (options.slack ?? 0) + 16
  const toLeft = before - viewport.left - 6
  const toRight = end - after - 6
  const room = Math.max(toLeft, toRight)
  if (space >= room && space > 0) {
    return { x: (left + right) / 2, anchor: 'middle', text: fit(name, space), inside: true } as const
  }
  const onLeft = toLeft > toRight && (options.milestone || fit(name, toRight) !== name)
  return onLeft
    ? { x: before, anchor: 'end', text: fit(name, toLeft), inside: false } as const
    : { x: after, anchor: 'start', text: fit(name, toRight), inside: false } as const
}

export function customBarInk(hex: string, progress = false) {
  // The progress fill mixes 28% black into the task's chosen sRGB color.
  const channel = (index: number) => {
    const value = parseInt(hex.slice(index, index + 2), 16) / 255 * (progress ? 0.72 : 1)
    return value < 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
  return luminance > 0.179 ? '#090f17' : '#fff'
}
