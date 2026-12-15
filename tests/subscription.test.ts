import test from 'node:test'
import assert from 'node:assert/strict'
import {anniversary,currentTerm,estimate,includesBenefit,managesSubscription,minimumSeats,rate,subscriptionSummary,validateSelection,MIN_PLAN,PLANS,type Benefit} from '../lib/subscription'

test('workspace benefits are cumulative and distinct from billing authority',()=>{
  for(const benefit of Object.keys(MIN_PLAN) as Benefit[]){
    assert.equal(includesBenefit('legacy',benefit),true)
    assert.equal(includesBenefit('trial',benefit),true)
    assert.equal(includesBenefit(undefined,benefit),false)
    assert.equal(includesBenefit('core',benefit),false)
    assert.equal(includesBenefit('enterprise',benefit),true)
  }
  assert.equal(includesBenefit('advanced','customFields'),true)
  assert.equal(includesBenefit('advanced','time'),false)
  assert.equal(includesBenefit('business','workload'),true)
  assert.equal(includesBenefit('business','conversion'),false)
  for (const teamRole of ['member','manager','viewer']) assert.equal(managesSubscription({role:'admin',teamRole}),false)
  assert.equal(managesSubscription({role:'admin',teamRole:'owner'}),true)
  assert.equal(managesSubscription({role:'administrator'}),true)
  assert.equal(managesSubscription({role:'administrator',shareProjectId:'project'}),false)
})
test('seat steps, discounts and integer cents apply even to direct API input',()=>{
  assert.equal(minimumSeats('advanced','annual',1),1)
  assert.equal(minimumSeats('advanced','monthly',1),5)
  assert.equal(minimumSeats('business','annual',6),10)
  assert.equal(minimumSeats('enterprise','annual',1),5)
  for(const plan of PLANS) {
    assert.throws(()=>validateSelection(plan,'monthly',1,0))
    assert.throws(()=>validateSelection(plan,'annual',5,6),/6 席/)
    for(const seats of [0, -2, null, NaN, Infinity, '1', 4, 1.5, 1000005]) assert.throws(()=>validateSelection(plan,'annual',seats,0))
  }
  for(const plan of ['trial','legacy','constructor','__proto__',{},null]) assert.throws(()=>validateSelection(plan,'annual',5,1))
  assert.throws(()=>validateSelection('core','weekly',5,1))
  assert.throws(()=>validateSelection('enterprise','monthly',5,1))
  assert.throws(()=>validateSelection('enterprise','annual',1,1))
  assert.deepEqual(rate(validateSelection('advanced','monthly',15,15)),{unitCents:1500,totalCents:22500})
  assert.deepEqual(rate(validateSelection('core','annual',1,1)),{unitCents:800,totalCents:9600})
  assert.deepEqual(rate(validateSelection('business','annual',20,17)),{unitCents:1700,totalCents:408000})
  assert.deepEqual(rate(validateSelection('enterprise','annual',5,5)),{unitCents:3500,totalCents:210000})
})
test('expiry is exclusive, a partial day is one remaining day',()=>{
  const end=new Date('2027-01-01T10:32:13Z')
  assert.equal(subscriptionSummary('trial',end,false,new Date(end.getTime()-1)).daysLeft,1)
  assert.equal(subscriptionSummary('trial',end,false,end).expired,true)
  assert.equal(subscriptionSummary('core',end,true,end).expired,false)
  assert.equal(subscriptionSummary('legacy',null,false,end).daysLeft,null)
})
test('renewal periods keep original day, leap years and UTC time across gaps',()=>{
  const anchor=new Date('2026-01-31T23:12:35.127Z')
  assert.equal(anniversary(anchor,'monthly',1).toISOString(),'2026-02-28T23:12:35.127Z')
  assert.equal(anniversary(anchor,'monthly',2).toISOString(),'2026-03-31T23:12:35.127Z')
  const leap=new Date('2024-02-29T05:00:00Z')
  assert.equal(anniversary(leap,'annual',1).toISOString(),'2025-02-28T05:00:00.000Z')
  assert.equal(currentTerm(leap,'annual',new Date('2028-02-29T04:59:59Z')).index,3)
  assert.equal(currentTerm(leap,'annual',new Date('2028-02-29T05:00:00Z')).index,4)
  const after=currentTerm(anchor,'monthly',new Date('2030-04-30T23:12:35.127Z'))
  assert.equal(after.index,51)
  assert.equal(after.end.toISOString(),'2030-05-31T23:12:35.127Z')
  assert.equal(anchor.toISOString(),'2026-01-31T23:12:35.127Z')
})
test('remaining value offsets the next period and carries forward without negative totals',()=>{
  const current={totalCents:22500,balanceCents:0,periodStart:'2026-06-01T00:00:00Z',endsAt:'2026-07-01T00:00:00Z'}
  const halfway=new Date('2026-06-16T00:00:00Z')
  const upgrade=estimate({plan:'business',cycle:'annual',seats:15},current,halfway)
  assert.deepEqual(upgrade,{unitCents:1900,totalCents:342000,creditCents:11250,dueCents:330750,balanceCents:0})
  const selection=validateSelection('core','monthly',5,5)
  assert.deepEqual(estimate(selection,current,halfway),{unitCents:900,totalCents:4500,creditCents:11250,dueCents:0,balanceCents:6750})
  assert.equal(estimate(selection,current,new Date(current.endsAt)).creditCents,0)
  assert.equal(estimate(selection,{...current,totalCents:123,balanceCents:3},halfway).creditCents,65)
  assert.equal(estimate(selection,{...current,endsAt:null},halfway).creditCents,0)
})
