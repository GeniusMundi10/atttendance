// PURPOSE: Exercise recovery verification and password-update behavior without a browser or live Auth project.
import assert from 'node:assert/strict'
import test from 'node:test'
import { createCodeRecoveryFlow, createRecoveryFlow, parseRecoveryFragment } from './app/reset-password/recovery.ts'

test('recovery parsing accepts only token_hash recovery links',()=>{
  assert.equal(parseRecoveryFragment('#token_hash=abc123&type=recovery'),'abc123')
  assert.equal(parseRecoveryFragment('#token_hash=abc123&type=invite'),null)
  assert.equal(parseRecoveryFragment('#type=recovery'),null)
})

test('verification uses the explicit auth client and requires a returned session',async()=>{
  const events=[]
  const auth={
    async verifyOtp(input){events.push(['verify',input]);return {data:{session:{access_token:'synthetic'}},error:null}},
    mfa:{async getAuthenticatorAssuranceLevel(){events.push(['aal']);return {data:{currentLevel:'aal2',nextLevel:'aal2'},error:null}}},
    async updateUser(){events.push(['update']);return {error:null}},
    async signOut(input){events.push(['signOut',input]);return {error:null}},
  }
  const flow=createRecoveryFlow(auth,'secret')
  assert.deepEqual(await flow.submit('long-enough','long-enough'),{status:'success'})
  assert.deepEqual(events.map(([name])=>name),['verify','aal','update','signOut'])
  assert.deepEqual(events[0][1],{token_hash:'secret',type:'recovery'})
  assert.deepEqual(events[3][1],{scope:'local'})
})

test('verification distinguishes retryable and invalid links',async()=>{
  const retry=createRecoveryFlow({async verifyOtp(){return {data:{session:null},error:Error('network timeout')}},mfa:{async getAuthenticatorAssuranceLevel(){throw Error('must not run')}}},'abc')
  assert.equal((await retry.submit('long-enough','long-enough')).status,'retry')
  const invalid=createRecoveryFlow({async verifyOtp(){return {data:{session:null},error:{code:'invalid_token',status:400,message:'invalid token'}}},mfa:{async getAuthenticatorAssuranceLevel(){throw Error('must not run')}}},'abc')
  assert.equal((await invalid.submit('long-enough','long-enough')).status,'invalid')
})

test('password validation and AAL2 gate prevent premature updates',async()=>{
  let updates=0
  const auth={
    async verifyOtp(){return {data:{session:{access_token:'synthetic'}},error:null}},
    mfa:{async getAuthenticatorAssuranceLevel(){return {data:{currentLevel:'aal1',nextLevel:'aal2'},error:null}}},
    async updateUser(){updates++;return {error:null}},
    async signOut(){return {error:null}},
  }
  const flow=createRecoveryFlow(auth,'abc')
  assert.equal((await flow.submit('short','short')).status,'validation')
  assert.equal((await flow.submit('long-enough','different')).status,'validation')
  assert.equal(updates,0)
  assert.equal((await flow.submit('long-enough','long-enough')).status,'mfa')
  assert.equal(updates,0)
})

test('verified session survives password-policy retries and only changes once',async()=>{
  let verifications=0, updates=0, signouts=0
  const auth={
    async verifyOtp(){verifications++;return {data:{session:{}},error:null}},
    mfa:{async getAuthenticatorAssuranceLevel(){return {data:{currentLevel:'aal1',nextLevel:'aal1'},error:null}}},
    async updateUser(){updates++;return {error:updates===1?{code:'weak_password'}:null}},
    async signOut(){signouts++;return {error:null}},
  }
  const flow=createRecoveryFlow(auth,'synthetic')
  assert.equal(verifications,0)
  assert.equal((await flow.submit('first-attempt','first-attempt')).status,'validation')
  assert.equal((await flow.submit('second-attempt','second-attempt')).status,'success')
  assert.equal((await flow.submit('third-attempt','third-attempt')).status,'invalid')
  assert.deepEqual([verifications,updates,signouts],[1,2,1])
})

test('a verification response without a recovery session cannot authorize a change',async()=>{
  const flow=createRecoveryFlow({async verifyOtp(){return {data:{session:null},error:null}}},'synthetic')
  assert.equal((await flow.submit('long-enough','long-enough')).status,'invalid')
})

test('an Admin code verifies with email and token, then reuses the same password and MFA steps',async()=>{
  const events=[]
  const auth=level=>({
    async verifyOtp(input){events.push(['verify',input]);return {data:{session:{}},error:null}},
    mfa:{async getAuthenticatorAssuranceLevel(){return {data:{currentLevel:level,nextLevel:'aal2'},error:null}}},
    async updateUser(){events.push(['update']);return {error:null}},
    async signOut(){events.push(['signOut']);return {error:null}},
  })
  const flow=createCodeRecoveryFlow(auth('aal2'),' a@example.test ',' 123456 ')
  assert.deepEqual(await flow.submit('long-enough','long-enough'),{status:'success'})
  assert.deepEqual(events[0],['verify',{email:'a@example.test',token:'123456',type:'recovery'}])
  assert.deepEqual(events.map(([n])=>n),['verify','update','signOut'])
  events.length=0
  const gated=createCodeRecoveryFlow(auth('aal1'),'a@example.test','123456')
  assert.equal((await gated.submit('long-enough','long-enough')).status,'mfa')
  assert.equal((await gated.submit('long-enough','long-enough')).status,'mfa')
  assert.deepEqual(events.map(([n])=>n),['verify'],'verified once, nothing updated before MFA')
})

test('a wrong or expired Admin code is invalid; a network failure can be retried',async()=>{
  const mfa={async getAuthenticatorAssuranceLevel(){throw Error('must not run')}}
  const bad=createCodeRecoveryFlow({async verifyOtp(){return {data:{session:null},error:{status:403,code:'otp_expired',message:'x'}}},mfa},'a@example.test','000000')
  assert.equal((await bad.submit('long-enough','long-enough')).status,'invalid')
  assert.equal((await bad.submit('long-enough','long-enough')).status,'invalid')
  let calls=0
  const flaky=createCodeRecoveryFlow({async verifyOtp(){calls++;return calls===1?{data:{session:null},error:Error('offline')}:{data:{session:{}},error:null}},
    mfa:{async getAuthenticatorAssuranceLevel(){return {data:{currentLevel:'aal1',nextLevel:'aal1'},error:null}}},async updateUser(){return {error:null}},async signOut(){return {error:null}}},'a@example.test','123456')
  assert.equal((await flaky.submit('long-enough','long-enough')).status,'retry')
  assert.equal((await flaky.submit('long-enough','long-enough')).status,'success')
})
