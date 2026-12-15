'use client'
import { useAppSelector } from '@/store/hooks'
import { includesBenefit, type Benefit } from '../subscription'

export function useBenefit(key:Benefit) {
  return useAppSelector(s=>{
    const sub=s.auth.user?.subscription
    return !!sub && !sub.expired && includesBenefit(sub.plan,key)
  })
}
