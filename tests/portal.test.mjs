// PURPOSE: Exercise the built Next portal and verify its face-enrollment UI contract over static and loopback checks.
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import next from 'next'

const source=name=>readFile(resolve('apps/web/app',name),'utf8')

test('the remembered account never holds a kiosk code, another person\'s record or an unapproved one',async()=>{
  const store=new Map();globalThis.localStorage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)}
  try {
    const {readLast,writeLast}=await import('../apps/web/app/lastAccount.ts'), account={state:'approved',operator:false,role:null}
    writeLast({userId:'a',account,me:{employeeId:'e',activeCodeRequest:{requestId:'secret-request',siteId:'s',state:'ISSUED',expiresAt:'x'}}})
    assert.doesNotMatch([...store.values()].join(),/secret-request|ISSUED/)
    assert.equal(readLast('a').me.employeeId,'e'); assert.equal(readLast('b'),null); assert.equal(readLast(undefined),null)
    writeLast({userId:'a',account:{...account,state:'deactivated'},me:null}); assert.equal(readLast('a'),null)
    writeLast(null); assert.equal(store.size,0)
  } finally { delete globalThis.localStorage }
})
test('the employee app keeps the account-wide face-enrollment contract',async()=>{
  const [home,admin,shell,styles,employee]=await Promise.all([source('Home.tsx'),source('admin/AdminHome.tsx'),source('AppShell.tsx'),source('styles.css'),source('admin/employee/page.tsx')])
  assert.match(shell,/api<Me>\('\/api\/me\/face-enrollment'/)
  assert.doesNotMatch(home,/api<[A-Za-z]*>\('\/api\/me\/face-enrollment'\s*,/)
  assert.match(home,/api<IssuedCode>\('\/api\/me\/face-enrollment\/codes'/)
  assert.doesNotMatch(home,/\/api\/me\/face-enrollment[^'`]*selected/)
  // Another account never inherits a code; an expired code is dropped.
  assert.match(home,/setEnrollmentCode\(null\)\s*\n\s*\}, \[email\]\)/)
  assert.match(home,/setEnrollmentCode\(current => current\?\.requestId === requestId \? null : current\)/)
  for (const file of [home,admin,shell]) assert.doesNotMatch(file,/localStorage|sessionStorage/)
  // Home never polls the server on a timer; it reloads on return to the app or a pull-down.
  assert.doesNotMatch(home,/set(Interval|Timeout)\([^\n]*(reload|setFaceReload|refresh)/)
  assert.match(home,/addEventListener\('visibilitychange'/)
  // A token renewal does not re-run the account check, and Admin loads team attendance in one request.
  assert.match(shell,/\}, \[userId, recheck\]\)/)
  // Shared GETs never outlive a write, a pull-to-refresh, a return to the app or a change of person.
  assert.match(shell,/const done = markBusy\(\)\s*try \{ return await send<T>\(path, token, init\) \} finally \{ cache\.clear\(\); done\(\) \}/)
  // The button that started a save shows it is busy until the save settles.
  assert.match(shell,/el\.setAttribute\('aria-busy', 'true'\)/)
  assert.match(styles,/button\[aria-busy="true"\]::before/)
  assert.match(shell,/visibilitychange', \(\) => \{ if \(document\.visibilityState === 'visible'\) cache\.clear\(\) \}/)
  assert.match(shell,/useEffect\(\(\) => \{\s*clearApiCache\(\)/)
  assert.match(await source('PullToRefresh.tsx'),/clearApiCache\(\)\s*registry\.forEach/)
  assert.match(admin,/api<\{ attendance: Attendance \}>\('\/api\/employees\/attendance'/)
  assert.match(home,/className="face-code-visual" aria-hidden="true">\{Array\.from\(visibleCode\.code\)\.map\(\(digit, i\) => <span key=\{i\}>\{digit\}<\/span>\)\}<\/span>/)
  assert.match(home,/Array\.from\(visibleCode\.code\)\.join\(', '\)/)
  assert.match(home,/Valid for <strong>\{countdown\(Date\.parse\(visibleCode\.expiresAt\) - now\)\}<\/strong>/)
  assert.match(employee,/\/api\/hr\/employees\/' \+ .*face-registration\/reset/)
  assert.match(employee,/id="reset-reason"/)
  assert.match(employee,/Confirm reset/)
  assert.match(admin,/reset=1/)
  assert.match(employee,/across all sites and invalidate pending enrollment codes and claims/)
  assert.match(shell,/SecondFactor auth=\{auth\}/)
  assert.match(shell,/signInWithPassword/)
  assert.match(styles,/\.face-code-visual/)
  assert.match(styles,/@media\(max-width:760px\)/)
})

test('the production portal serves sign-in and protects its API routes',async t=>{
  process.env.NEXT_PUBLIC_SUPABASE_URL='https://elt-auth.example.invalid'
  const app=next({dev:false,dir:resolve('apps/web'),hostname:'127.0.0.1'})
  await app.prepare()
  const server=createServer(app.getRequestHandler())
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve))
    await app.close()
  })
  await new Promise((ready,fail)=>server.listen(0,'127.0.0.1',ready).once('error',fail))
  const url='http://127.0.0.1:'+server.address().port
  const page=await fetch(url)
  assert.equal(page.status,200)
  assert.match(await page.text(),/HR Flow · ELT Corporate/)
  assert.equal((await fetch(url+'/elt.png')).status,200)
  const receipts=await fetch(url+'/api/employees')
  assert.equal(receipts.status,401)
  assert.deepEqual(await receipts.json(),{error:'sign_in_required'})
  const faceStatus=await fetch(url+'/api/me/face-enrollment')
  assert.equal(faceStatus.status,401)
  assert.deepEqual(await faceStatus.json(),{error:'sign_in_required'})
  assert.match(faceStatus.headers.get('cache-control')??'',/private, no-store/)
  const issueCode=await fetch(url+'/api/me/face-enrollment/codes',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})
  assert.equal(issueCode.status,401)
  assert.deepEqual(await issueCode.json(),{error:'sign_in_required'})
  const reset=await fetch(url+'/api/hr/employees/00000000-0000-4000-8000-000000000001/face-registration/reset',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})
  assert.equal(reset.status,401)
  assert.deepEqual(await reset.json(),{error:'sign_in_required'})
  const adminCandidates=await fetch(url+'/api/admin/candidates')
  assert.equal(adminCandidates.status,401)
  const promote=await fetch(url+'/api/admin/employees/00000000-0000-4000-8000-000000000001/promote',{method:'POST'})
  assert.equal(promote.status,401)
  const corrections=await fetch(url+'/corrections')
  assert.equal(corrections.status,200)
  assert.match(await corrections.text(),/HR Flow · ELT Corporate/)
  const correctionApi=await fetch(url+'/api/corrections/requests')
  assert.equal(correctionApi.status,401)
  const leave=await fetch(url+'/leave')
  assert.equal(leave.status,200)
  const leaveApi=await fetch(url+'/api/leave/requests')
  assert.equal(leaveApi.status,401)
  const punch=await fetch(url+'/api/kiosk/punches',{method:'POST',body:'{}'})
  assert.equal(punch.status,415)
  const whatsappPost=await fetch(url+'/api/internal/whatsapp',{method:'POST'})
  assert.equal(whatsappPost.status,401)
  assert.deepEqual(await whatsappPost.json(),{error:'Unauthorized'})
  assert.match(whatsappPost.headers.get('cache-control')??'',/no-store/i)
  const whatsappGet=await fetch(url+'/api/internal/whatsapp')
  assert.equal(whatsappGet.status,405)
})

test('every portal screen reloads on pull-to-refresh',async()=>{
  const shell=await source('AppShell.tsx')
  assert.match(shell,/<PullToRefresh onPull=\{\(\) => setRecheck\(n => n \+ 1\)\}><ViewTransition key=\{path\}[^>]*>\{children\}<\/ViewTransition><\/PullToRefresh>/)
  // No screen keeps its own Refresh or Check again button: pulling down is the one way to reload.
  for (const file of ['Home.tsx','leave/LeavePortal.tsx','AppShell.tsx']) assert.doesNotMatch(await source(file),/>\s*(Refresh|Check again)\s*</,file)
  for (const file of ['Home.tsx','report/Report.tsx','leave/LeavePortal.tsx','corrections/page.tsx','profile/page.tsx','schedule/SchedulePortal.tsx','admin/AdminHome.tsx','admin/PeopleList.tsx','admin/employee/page.tsx','field/page.tsx','onboarding/page.tsx'])
    assert.match(await source(file),/useOnRefresh\(/,file)
})

test('live updates join private channels and reload only the section that changed',async()=>{
  const [shell,admin]=await Promise.all([source('AppShell.tsx'),source('admin/AdminHome.tsx')])
  assert.match(shell,/auth\.realtime\.setAuth\(token\)/)
  assert.match(shell,/config: \{ private: true \}/)
  assert.match(shell,/\{ event: 'changed' \}/)
  assert.match(shell,/user:\$\{userId\}`, \.\.\.\(operator \? \[`ops:\$\{company\}`\]/)
  // A signal drops only the remembered answers its kind can affect, before any section reloads.
  assert.match(shell,/if \(LIVE_PATHS\[kind\]\?\.some\(prefix => path\.startsWith\(prefix\)\)\) cache\.delete\(path\)\s*if \(document\.visibilityState === 'visible'\) liveListeners/)
  // Home draws the last answers at once instead of starting from Loading.
  assert.match(shell,/useState<Me \| null>\(\(\) => cached<Me>\('\/api\/me\/face-enrollment'\)/)
  for (const kind of ['punch','signup','face','correction']) assert.ok(admin.includes(`useLive(['${kind}']`),kind)
  for (const file of ['Home.tsx','leave/LeavePortal.tsx','corrections/page.tsx','admin/OnboardingRow.tsx','admin/DocumentsReview.tsx'])
    assert.match(await source(file),/useLive\(/,file)
})
