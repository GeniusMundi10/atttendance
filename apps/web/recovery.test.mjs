// PURPOSE: Lock the password-recovery fragment, explicit-submit, and MFA portal contract.
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const source=name=>readFile(resolve('app',name),'utf8')

test('password recovery consumes a one-time fragment and requires explicit update',async()=>{
  const [recovery,shell,secondFactor]=await Promise.all([source('reset-password/page.tsx'),source('AppShell.tsx'),source('SecondFactor.tsx')])
  assert.match(recovery,/createClient\(/); assert.match(recovery,/location\.hash/); assert.match(recovery,/parseRecoveryFragment/)
  assert.match(recovery,/createRecoveryFlow/); assert.match(recovery,/onSubmit/)
  assert.match(recovery,/setMessage|setError/); assert.doesNotMatch(recovery,/localStorage|sessionStorage/)
  assert.match(shell,/SecondFactor auth=\{auth\}/); assert.match(secondFactor,/challengeAndVerify\(/)
})

test('reset requests are explicit, generic, and independent of the signed-in portal user',async()=>{
  const [request,shell,page]=await Promise.all([source('ResetRequest.tsx'),source('AppShell.tsx'),source('reset-password/page.tsx')])
  assert.match(request,/resetPasswordForEmail\(email\.trim\(\),\s*\{\s*redirectTo:/)
  assert.match(request,/If an account exists for that email, we sent a password reset link\./)
  assert.match(shell,/<ResetRequest /)
  assert.match(page,/<ResetRequest \/>/)
  for (const component of [request,page]) {
    assert.match(component,/persistSession: false/)
    assert.match(component,/detectSessionInUrl: false/)
    assert.match(component,/autoRefreshToken: false/)
  }
})

test('the Admin-assisted path asks the server, never the browser, for a code and verifies it as a one-time code',async()=>{
  const [request,page]=await Promise.all([source('ResetRequest.tsx'),source('reset-password/page.tsx')])
  assert.match(request,/\/api\/password-reset\/requests/); assert.match(request,/Send to Admin/)
  assert.match(request,/Your Admin will contact you with a 6-digit code\./)
  assert.match(page,/createCodeRecoveryFlow/); assert.match(page,/autoComplete="one-time-code"/); assert.match(page,/inputMode="numeric"/)
  assert.doesNotMatch(page,/localStorage|sessionStorage/)
})
