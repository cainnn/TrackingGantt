import type { taskAvatars } from '@/lib/ganttLabels'

export default function TaskAvatars({ avatars, barEnd, cy, separator }: {
  avatars: NonNullable<ReturnType<typeof taskAvatars>>; barEnd: number; cy: number; separator: boolean
}) {
  const { names, size, badges, width } = avatars
  const r = size / 2
  const label = names.join('、')
  return <g data-chart-avatars="" role="img" aria-label={'负责人 ' + label}
    transform={`translate(${barEnd + 16} ${cy})`} pointerEvents="none">
    <title>{label}</title>
    {badges.map(({ text, fill }, i) => <g key={i} transform={`translate(${r + i * (size + 2)} 0)`}>
      <circle r={r} fill={fill} stroke="#fff" strokeWidth={1.25} />
      <text y={0.5} textAnchor="middle" dominantBaseline="central" fill="white"
        fontSize={Math.min(12, size * 0.56, (size - 2) * 1.5 / Array.from(text).length)}>{text}</text>
    </g>)}
    {separator && <path d={`M${width - 9},-6v12`} stroke="#85909d" />}
  </g>
}
