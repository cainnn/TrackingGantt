import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mailTestLabel, needsMailPassword, type MailSettings} from '../lib/teamMailSettings'

const smtp: MailSettings = {
  sender:'sender@example.invalid', username:'account',
  host:'smtp.example.invalid', port:465, tls:'implicit',
  public_url:'https://app.example.invalid', imap:null,
}
const incoming = {host:'imap.example.invalid', port:993, tls:'implicit' as const, username:'account'}
const both = {...smtp, imap:incoming}

test('Changing only the public origin or disabling IMAP does not require re-entering a password',()=>{
  assert.equal(needsMailPassword(smtp, {...smtp,public_url:'https://new.example.invalid'}),false)
  assert.equal(needsMailPassword(both, smtp),false)
  assert.equal(needsMailPassword(both, {...both,host:'SMTP.EXAMPLE.INVALID'}),false)
  assert.equal(needsMailPassword(null, smtp),true)
})

test('New authentication destinations cannot receive an old password',()=>{
  assert.equal(needsMailPassword(smtp,both),true)
  for (const patch of [{host:'elsewhere.example.invalid'},{username:'someone'},{port:1234},{tls:'starttls' as const}]){
    assert.equal(needsMailPassword(both,{...both,...patch}),true)
    assert.equal(needsMailPassword(both,{...both,imap:{...incoming,...patch}}),true)
  }
  assert.equal(needsMailPassword(both,{...both,username:'ACCOUNT'}),true)
})

test('The self-test label matches the short reference printed in the email',()=>{
  assert.equal(mailTestLabel('b3df412a-4f0a-4abd-8056-448c9707c82c'),'B3DF412A')
})
