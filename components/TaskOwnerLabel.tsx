// Render initials decoratively so clipboard values are always plain names.
export default function TaskOwnerLabel({names}:{names:string}) {
  const label=names.trim()
  const initial=Array.from(label)[0]?.toUpperCase()
  return <span className="task-owner-label" title={label || '未分配'}>
    {initial?<i aria-hidden="true" data-initial={initial} data-tone={initial.codePointAt(0)!%4}/>:
      <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8.3"/><circle cx="10" cy="7" r="3"/><path d="M4.5 16c1.2-5.8 9.8-5.8 11 0"/></svg>}
    <span>{label||'未分配'}</span>
  </span>
}
