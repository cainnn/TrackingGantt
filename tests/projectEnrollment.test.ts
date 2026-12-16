import test from 'node:test'
import assert from 'node:assert/strict'
import {validMemberHours} from '../lib/projectEnrollment'

test('new and existing assignments support explicit zero and two decimal places',()=>{
  for(const hours of [0,0.01,0.07,2.35,7.5,8,99999.99,100000])assert.ok(validMemberHours(hours))
})

test('member enrollment refuses corrupt or silently rounded task estimates',()=>{
  for(const hours of [-1,1.001,12.345,100000.01,NaN,Infinity,null,undefined,'8',[],{},false]) {
    assert.equal(validMemberHours(hours),false)
  }
})
