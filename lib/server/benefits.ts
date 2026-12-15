import { NextResponse } from 'next/server'
import type { JwtPayload } from '../auth'
import { benefitMessage, includesBenefit, type Benefit } from '../subscription'
import { failure } from '../result'
import { InputError } from './teamApi'
import type {TaskMeta} from '../projectWorkspace'

export function allowed(user:JwtPayload,key:Benefit) {
  return includesBenefit(user.subscription?.plan,key)
}
export function requireBenefit(user:JwtPayload,key:Benefit) {
  if(!allowed(user,key))throw new InputError(benefitMessage(key),403)
}
export function deniedBenefit(key:Benefit) {
  return NextResponse.json(failure(benefitMessage(key),403),{status:403})
}
export function omitBudget(meta:Record<string,TaskMeta>) {
  for(const entry of Object.values(meta)) {
    delete entry.budgetCents
    entry.people?.forEach(p=>{delete p.convertedCostCents})
  }
}
