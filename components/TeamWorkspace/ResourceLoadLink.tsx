import Link from 'next/link'

export default function ResourceLoadLink({kind,id,name}:{kind:'member'|'virtual';id:string;name:string}){
  const href='/dashboard?view=load&resource='+encodeURIComponent(kind+':'+id)
  return <Link className="roster-load-link" prefetch={false} target="_blank" rel="noopener"
    href={href} aria-label={'查看'+name+'的跨项目工作负载'}>查看负载 ↗</Link>
}
