// PURPOSE: Exercise monthly credit, concurrent requests, scoped decisions, and overrides on PostgreSQL.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { AccessDeniedError, AccessMfaRequiredError, resolveAuthenticatedSubject } from '../access/access.ts'
import { applyForPaidLeave, attachmentDownloadUrl, attachmentUploadUrl, confirmAttachment, decidePaidLeave, getLeaveBalance, getLeaveDays, LeaveError, listLeaveRequests } from './leave.ts'

test('monthly paid day is reserved once and only scoped actors decide it',{
  skip: !process.env.LEAVE_TEST_DATABASE_URL && 'Set LEAVE_TEST_DATABASE_URL for PostgreSQL test',
},async ()=>{
  const pg=await import('pg')
  const schema='leave_test_'+randomUUID().replaceAll('-','')
  const clients=[new pg.default.Client({connectionString:process.env.LEAVE_TEST_DATABASE_URL}),
    new pg.default.Client({connectionString:process.env.LEAVE_TEST_DATABASE_URL})]
  const [a,b]=clients
  await Promise.all(clients.map(c=>c.connect()))
  try {
    await a.query(`CREATE SCHEMA "${schema}"`)
    await Promise.all(clients.map(c=>c.query(`SET search_path TO "${schema}"`)))
    const accessSql=await readFile(fileURLToPath(new URL('../access/migrations/001_access.sql',import.meta.url)),'utf8')
    const leaveSql=await readFile(fileURLToPath(new URL('./migrations/001_paid_leave.sql',import.meta.url)),'utf8')
    const scheduleSql=await readFile(fileURLToPath(new URL('../schedule/migrations/001_schedule.sql',import.meta.url)),'utf8')
    const leaveTypeSql=await readFile(fileURLToPath(new URL('./migrations/002_leave_type.sql',import.meta.url)),'utf8')
    await a.query(accessSql);await a.query(leaveSql);await a.query(leaveTypeSql);await a.query(scheduleSql)
    for (const f of ['../access/migrations/002_employee_code.sql','../access/migrations/003_signup_requests.sql','../access/migrations/008_joined_on.sql','../access/migrations/009_company.sql','../access/migrations/011_default_manager.sql','./migrations/003_policy.sql','./migrations/004_leave_more.sql','./migrations/005_short_leave_halves.sql','./migrations/007_short_leave_minutes.sql','../schedule/migrations/005_policy_day.sql','../schedule/migrations/006_employee_timings.sql']) await a.query(await readFile(fileURLToPath(new URL(f,import.meta.url)),'utf8'))
    const today=(await a.query("SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS d")).rows[0].d as string
    const next=new Date(Date.parse(today+'T00:00:00Z')+86400000).toISOString().slice(0,10)
    const employee=randomUUID(),manager=randomUUID(),stranger=randomUUID(),hr=randomUUID(),admin=randomUUID()
    for (const [id,name] of [[employee,'Employee'],[manager,'Manager'],[stranger,'Stranger'],[hr,'HR'],[admin,'Admin']]) {
      await a.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)',[id,name])
      await a.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)',
        ['issuer',id,id])
    }
    await a.query('INSERT INTO access_manager_reports(manager_id,report_id) VALUES ($1,$2)',[manager,employee])
    await a.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'HR')",[hr])
    await a.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')",[admin])
    await a.query('INSERT INTO leave_work_dates(employee_id,work_date) VALUES ($1,$2)',[employee,next])
    const subject=(id:string,aal?:string)=>({authProvider:'issuer',authSubject:id,aal})
    const employeeActor=await resolveAuthenticatedSubject(a,subject(employee))
    const managerActor=await resolveAuthenticatedSubject(a,subject(manager))
    const strangerActor=await resolveAuthenticatedSubject(a,subject(stranger))
    await assert.rejects(resolveAuthenticatedSubject(a,subject(hr)),AccessMfaRequiredError)
    const hrActor=await resolveAuthenticatedSubject(a,subject(hr,'aal2'))
    const adminActor=await resolveAuthenticatedSubject(a,subject(admin,'aal1'))
    async function tx<T>(client:typeof a,work:()=>Promise<T>):Promise<T> {
      await client.query('BEGIN')
      try {const result=await work();await client.query('COMMIT');return result}
      catch(error) {await client.query('ROLLBACK');throw error}
    }
    assert.equal((await getLeaveBalance(a,employeeActor)).available,1)
    await assert.rejects(tx(a,()=>applyForPaidLeave(a,employeeActor,{workDate:next,note:'   '})),
      (error:unknown)=>error instanceof LeaveError && error.code==='note_required')
    // Everyone follows the standard shift, so a Sunday is never a leave date.
    let sunday=next
    while (new Date(sunday+'T00:00:00Z').getUTCDay()!==0) sunday=new Date(Date.parse(sunday+'T00:00:00Z')+86400000).toISOString().slice(0,10)
    if (sunday.slice(0,7)===today.slice(0,7)) await assert.rejects(tx(a,()=>applyForPaidLeave(a,managerActor,{workDate:sunday,note:'Family'})),
      (error:unknown)=>error instanceof LeaveError && error.code==='not_scheduled_work_date')
    const results=await Promise.allSettled([
      tx(a,()=>applyForPaidLeave(a,employeeActor,{workDate:next,note:'Family'})),
      tx(b,()=>applyForPaidLeave(b,employeeActor,{workDate:next,note:'Family'})),
    ])
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
    assert.equal(results.filter(r=>r.status==='rejected').length,1)
    assert.equal((await getLeaveBalance(a,employeeActor)).reserved,1)
    const requests=await listLeaveRequests(a,managerActor)
    assert.equal(requests.length,1)
    const id=requests[0]!.id
    assert.equal((await listLeaveRequests(a,strangerActor)).length,0)
    await assert.rejects(tx(a,()=>decidePaidLeave(a,employeeActor,{id,decision:'APPROVE'})),
      (error:unknown)=>error instanceof LeaveError && error.code==='self_decision_forbidden')
    await assert.rejects(tx(a,()=>decidePaidLeave(a,strangerActor,{id,decision:'APPROVE'})))
    // Companies: a GROWBRO operator neither sees nor decides an ELT request, and the ELT operators do not see theirs.
    const [gbHr,gbEmp]=[randomUUID(),randomUUID()]
    for (const [gid,name] of [[gbHr,'Gb HR'],[gbEmp,'Gb Emp']]) {
      await a.query("INSERT INTO access_employees(id,display_name,company) VALUES ($1,$2,'GROWBRO')",[gid,name])
      await a.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)',['issuer',gid,gid])
    }
    await a.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'HR')",[gbHr])
    const gbHrActor=await resolveAuthenticatedSubject(a,subject(gbHr,'aal2')), gbEmpActor=await resolveAuthenticatedSubject(a,subject(gbEmp))
    assert.equal((await listLeaveRequests(a,gbHrActor)).length,0)
    await assert.rejects(tx(a,()=>decidePaidLeave(a,gbHrActor,{id,decision:'REJECT',reason:'cross'})),AccessDeniedError)
    await a.query('INSERT INTO leave_work_dates(employee_id,work_date) VALUES ($1,$2)',[gbEmp,next])
    const gbRequest=await tx(a,()=>applyForPaidLeave(a,gbEmpActor,{workDate:next,note:'Family'}))
    assert.ok(!(await listLeaveRequests(a,hrActor)).some(r=>r.employeeId===gbEmp))
    assert.ok(!(await listLeaveRequests(a,adminActor)).some(r=>r.employeeId===gbEmp))
    await assert.rejects(tx(a,()=>decidePaidLeave(a,adminActor,{id:gbRequest.id,decision:'REJECT',reason:'cross'})),AccessDeniedError)
    assert.equal((await listLeaveRequests(a,gbHrActor)).find(r=>r.id===gbRequest.id)?.canDecide,true)
    await tx(a,()=>decidePaidLeave(a,gbHrActor,{id:gbRequest.id,decision:'APPROVE',reason:'ok'}))
    await assert.rejects(tx(a,()=>decidePaidLeave(a,managerActor,{id,decision:'REJECT'})),
      (error:unknown)=>error instanceof LeaveError && error.code==='reason_required')
    await tx(a,()=>decidePaidLeave(a,managerActor,{id,decision:'APPROVE'}))
    assert.deepEqual(await getLeaveBalance(a,employeeActor),{
      month:today.slice(0,7),credit:1,available:0,reserved:0,used:1,shortHoursLeft:8,optionalHolidayLeft:1,optionalHolidayFrom:null})
    await assert.rejects(tx(a,()=>decidePaidLeave(a,managerActor,{id,decision:'REJECT',reason:'Late'})),
      (error:unknown)=>error instanceof LeaveError && error.code==='manager_cannot_override')
    // HR and Admins neither see nor decide while someone is the reporting manager; with nobody set they step in.
    for (const other of [adminActor,hrActor]) {
      assert.ok(!(await listLeaveRequests(a,other)).some(r=>r.id===id))
      await assert.rejects(tx(a,()=>decidePaidLeave(a,other,{id,decision:'REJECT',reason:'Not mine'})),AccessDeniedError)
    }
    await a.query('UPDATE access_manager_reports SET active=false WHERE report_id=$1',[employee])
    await assert.rejects(tx(a,()=>decidePaidLeave(a,adminActor,{id,decision:'REJECT'})),
      (error:unknown)=>error instanceof LeaveError && error.code==='reason_required')
    await assert.rejects(tx(a,()=>decidePaidLeave(a,hrActor,{id,decision:'REJECT'})),
      (error:unknown)=>error instanceof LeaveError && error.code==='reason_required')
    await tx(a,()=>decidePaidLeave(a,hrActor,{id,decision:'REJECT',reason:'Schedule correction'}))
    assert.equal((await getLeaveBalance(a,employeeActor)).available,1)
    assert.equal((await listLeaveRequests(a,employeeActor)).find(r=>r.id===id)?.decisionReason,'Schedule correction')
    await tx(a,()=>decidePaidLeave(a,hrActor,{id,decision:'APPROVE',reason:'Verified schedule'}))
    assert.equal((await getLeaveBalance(a,employeeActor)).used,1)
    const history=await a.query('SELECT from_status,to_status,is_override FROM leave_decisions WHERE request_id=$1 ORDER BY decided_at,id',[id])
    assert.equal(history.rows.length,3)
    assert.equal(history.rows.filter(row=>row.is_override).length,2)

    await a.query('UPDATE access_manager_reports SET active=true WHERE report_id=$1',[employee])

    // Unpaid leave: one active request per date, and the paid-day balance never moves.
    await assert.rejects(tx(a,()=>applyForPaidLeave(a,employeeActor,{workDate:next,note:'Family',leaveType:'UNPAID'})),
      (error:unknown)=>error instanceof LeaveError && error.code==='date_already_requested')
    await assert.rejects(tx(a,()=>applyForPaidLeave(a,employeeActor,{workDate:next,note:'Family',leaveType:'SICK'})),
      (error:unknown)=>error instanceof LeaveError && error.code==='invalid_leave_type')
    const later=new Date(Date.parse(next+'T00:00:00Z')+86400000).toISOString().slice(0,10)
    if (later.slice(0,7)===today.slice(0,7)) {
      await a.query('INSERT INTO leave_work_dates(employee_id,work_date) VALUES ($1,$2)',[employee,later])
      const before=await getLeaveBalance(a,employeeActor)
      assert.equal(before.available,0)
      const unpaid=await tx(a,()=>applyForPaidLeave(a,employeeActor,{workDate:later,note:'Travel',leaveType:'UNPAID'}))
      assert.equal((await listLeaveRequests(a,employeeActor)).find(r=>r.id===unpaid.id)?.leaveType,'UNPAID')
      await tx(a,()=>decidePaidLeave(a,managerActor,{id:unpaid.id,decision:'APPROVE'}))
      assert.deepEqual(await getLeaveBalance(a,employeeActor),before)
    }

    // Policy kinds, for a fresh employee: half-day paid, unpaid only after paid, short leave hours, optional holiday.
    const work:string[]=[]
    for (let d=next; d.slice(0,7)===today.slice(0,7) && work.length<5; d=new Date(Date.parse(d+'T00:00:00Z')+86400000).toISOString().slice(0,10))
      if (new Date(d+'T00:00:00Z').getUTCDay()!==0) work.push(d)
    if (work.length<5) return
    const [d1,d2,d3,d4,d5]=work as [string,string,string,string,string]
    const policy=randomUUID(), monthStart=today.slice(0,7)+'-01'
    await a.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)',[policy,'Policy'])
    await a.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)',['issuer',policy,policy])
    const me=await resolveAuthenticatedSubject(a,subject(policy))
    const code=(c:string)=>(error:unknown)=>error instanceof LeaveError && error.code===c
    const apply=(input:Record<string,unknown>&{workDate:string})=>tx(a,()=>applyForPaidLeave(a,me,{note:'Reason',...input}))
    await assert.rejects(apply({workDate:d1,leaveType:'UNPAID'}),code('paid_leave_available'))
    const half=await apply({workDate:d1,leaveType:'PAID',portion:'FIRST_HALF'})
    assert.equal((await getLeaveBalance(a,me)).available,0.5)
    await assert.rejects(apply({workDate:d2,leaveType:'UNPAID'}),code('paid_leave_available'))
    await apply({workDate:d2,leaveType:'PAID',portion:'SECOND_HALF'})
    await tx(a,()=>decidePaidLeave(a,adminActor,{id:half.id,decision:'APPROVE',reason:'Approved'}))
    assert.deepEqual(await getLeaveBalance(a,me),{month:today.slice(0,7),credit:1,available:0,reserved:0.5,used:0.5,shortHoursLeft:8,optionalHolidayLeft:1,optionalHolidayFrom:null})
    await assert.rejects(apply({workDate:d3,leaveType:'SHORT',shortHours:1,shortStart:'10:00',portion:'FIRST_HALF'}),code('invalid_portion'))
    await assert.rejects(apply({workDate:d3,leaveType:'SHORT',shortHours:181/60,shortStart:'10:00'}),code('invalid_short_hours'))
    await assert.rejects(apply({workDate:d3,leaveType:'SHORT',shortHours:1.255,shortStart:'10:00'}),code('invalid_short_hours'))
    await assert.rejects(apply({workDate:d3,leaveType:'SHORT',shortHours:0,shortStart:'10:00'}),code('invalid_short_hours'))
    // Five and a half of the month's eight hours are already taken.
    await a.query('INSERT INTO leave_work_dates(employee_id,work_date) VALUES ($1,$2)',[policy,monthStart])
    for (const h of [2,2,1.5]) await a.query(`INSERT INTO leave_requests(id,employee_id,month_start,work_date,status,note,leave_type,short_hours)
      VALUES ($1,$2,$3,$3,'APPROVED','x','SHORT',$4)`,[randomUUID(),policy,monthStart,h])
    assert.equal((await getLeaveBalance(a,me)).shortHoursLeft,2.5)
    await apply({workDate:d3,leaveType:'SHORT',shortHours:2.5,shortStart:'10:00'})
    assert.equal((await getLeaveBalance(a,me)).shortHoursLeft,0)
    await assert.rejects(apply({workDate:d4,leaveType:'SHORT',shortHours:0.5,shortStart:'10:00'}),code('short_leave_limit'))
    await apply({workDate:d4,leaveType:'UNPAID'})
    // Optional holiday: restricted dates only, three months after joining, once a year.
    await assert.rejects(apply({workDate:d5,leaveType:'OPTIONAL'}),code('not_restricted_holiday'))
    const site=randomUUID()
    await a.query('INSERT INTO access_sites(id,name) VALUES ($1,$2)',[site,'Office'])
    await a.query(`INSERT INTO schedule_holidays(id,site_id,shift_id,holiday_date,name,classification)
      VALUES ($1,$2,'6f1d0c1e-5a52-4f0e-9a39-0a1b8f3c2d01',$3,'Festival','RESTRICTED')`,[randomUUID(),site,d5])
    await a.query('UPDATE access_employees SET joined_on=$2 WHERE id=$1',[policy,today])
    await assert.rejects(apply({workDate:d5,leaveType:'OPTIONAL'}),code('optional_holiday_not_yet'))
    await a.query("UPDATE access_employees SET joined_on='2020-01-01' WHERE id=$1",[policy])
    const earlier=randomUUID()
    await a.query(`INSERT INTO leave_requests(id,employee_id,month_start,work_date,status,note,leave_type) VALUES ($1,$2,$3,$3,'APPROVED','x','OPTIONAL')`,[earlier,policy,monthStart])
    await assert.rejects(apply({workDate:d5,leaveType:'OPTIONAL'}),code('optional_holiday_used'))
    await a.query("UPDATE leave_requests SET status='REJECTED' WHERE id=$1",[earlier])
    await apply({workDate:d5,leaveType:'OPTIONAL'})
    assert.equal((await getLeaveBalance(a,me)).optionalHolidayLeft,0)
  } finally {
    await Promise.all(clients.map(c=>c.query('ROLLBACK').catch(()=>{})))
    await Promise.all(clients.map(c=>c.query('RESET search_path').catch(()=>{})))
    await a.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    await Promise.all(clients.map(c=>c.end()))
  }
})

test('ranges, short-leave start, batch decisions and attachments',{
  skip: !process.env.LEAVE_TEST_DATABASE_URL && 'Set LEAVE_TEST_DATABASE_URL for PostgreSQL test',
},async ()=>{
  const pg=await import('pg')
  const schema='leave_more_'+randomUUID().replaceAll('-','')
  const a=new pg.default.Client({connectionString:process.env.LEAVE_TEST_DATABASE_URL})
  await a.connect()
  const realFetch=globalThis.fetch, env={url:process.env.NEXT_PUBLIC_SUPABASE_URL,key:process.env.SUPABASE_SECRET_KEY}
  try {
    await a.query(`CREATE SCHEMA "${schema}"`)
    await a.query(`SET search_path TO "${schema}"`)
    for (const f of ['../access/migrations/001_access.sql','../access/migrations/002_employee_code.sql','../access/migrations/003_signup_requests.sql','./migrations/001_paid_leave.sql','./migrations/002_leave_type.sql','../schedule/migrations/001_schedule.sql',
      '../access/migrations/008_joined_on.sql','../access/migrations/009_company.sql','../access/migrations/011_default_manager.sql','./migrations/003_policy.sql','./migrations/004_leave_more.sql','./migrations/005_short_leave_halves.sql','./migrations/007_short_leave_minutes.sql','../schedule/migrations/005_policy_day.sql','../schedule/migrations/006_employee_timings.sql'])
      await a.query(await readFile(fileURLToPath(new URL(f,import.meta.url)),'utf8'))
    const today=(await a.query("SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS d")).rows[0].d as string
    const add=(d:string,n:number)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10)
    const dow=(d:string)=>new Date(d+'T00:00:00Z').getUTCDay()
    const workday=(d:string)=>{while(dow(d)===0)d=add(d,1);return d}
    const person=async(name:string)=>{
      const id=randomUUID()
      await a.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)',[id,name])
      await a.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)',['issuer',id,id])
      return {id,actor:await resolveAuthenticatedSubject(a,{authProvider:'issuer',authSubject:id})}
    }
    const emp=await person('Emp'), mgr=await person('Mgr'), other=await person('Other')
    await a.query('INSERT INTO access_manager_reports(manager_id,report_id) VALUES ($1,$2)',[mgr.id,emp.id])
    async function tx<T>(work:()=>Promise<T>):Promise<T> {
      await a.query('BEGIN')
      try {const r=await work();await a.query('COMMIT');return r}
      catch(error) {await a.query('ROLLBACK');throw error}
    }
    const code=(c:string)=>(error:unknown)=>error instanceof LeaveError && error.code===c
    const apply=(input:Record<string,unknown>&{workDate:string})=>tx(()=>applyForPaidLeave(a,emp.actor,{note:'Reason',...input}))
    // A 10-day range that runs over the next month end whenever it can (31 Dec -> Jan in December).
    const nextMonth=add(today.slice(0,7)+'-28',5).slice(0,7)+'-01'
    const start=add(nextMonth,-4)>today?add(nextMonth,-4):add(today,1), end=add(start,9)

    // The window opens on the 1st of last month; the day before it is refused, ranges included.
    const lastFirst=add(today.slice(0,7)+'-01',-1).slice(0,7)+'-01', before=add(lastFirst,-1)
    await assert.rejects(apply({workDate:before,leaveType:'PAID'}),code('date_out_of_window'))
    await assert.rejects(apply({workDate:before,toDate:add(before,4),leaveType:'UNPAID'}),code('date_out_of_window'))
    await assert.rejects(apply({workDate:add(today,61),leaveType:'PAID'}),code('date_out_of_window'))
    await assert.rejects(apply({workDate:start,toDate:end,leaveType:'PAID'}),code('range_only_unpaid'))
    await assert.rejects(apply({workDate:start,toDate:end,leaveType:'UNPAID',portion:'FIRST_HALF'}),code('invalid_portion'))
    await assert.rejects(apply({workDate:add(today,1),toDate:add(today,32),leaveType:'UNPAID'}),code('range_too_long'))
    await assert.rejects(apply({workDate:add(today,50),toDate:add(today,61),leaveType:'UNPAID'}),code('date_out_of_window'))
    let sunday=add(today,1); while (dow(sunday)!==0) sunday=add(sunday,1)
    await assert.rejects(apply({workDate:sunday,leaveType:'UNPAID'}),code('not_scheduled_work_date'))
    await assert.rejects(apply({workDate:sunday,toDate:sunday,leaveType:'UNPAID'}),code('not_scheduled_work_date'))

    const expected:string[]=[]
    for (let d=start;d<=end;d=add(d,1)) if (dow(d)!==0) expected.push(d)
    const months=[...new Set(expected.map(d=>d.slice(0,7)+'-01'))]
    // Paid-first, month by month: refused until every month touched has its paid day reserved.
    for (const m of months) {
      await assert.rejects(apply({workDate:start,toDate:end,leaveType:'UNPAID'}),code('paid_leave_available'))
      await a.query(`INSERT INTO leave_balances(employee_id,month_start,reserved) VALUES ($1,$2,1) ON CONFLICT (employee_id,month_start) DO UPDATE SET reserved=1`,[emp.id,m])
    }
    const batch=await apply({workDate:start,toDate:end,leaveType:'UNPAID'})
    assert.deepEqual(batch.days,expected)
    assert.ok(batch.batchId)
    const rows=await a.query("SELECT to_char(work_date,'YYYY-MM-DD') AS d,to_char(month_start,'YYYY-MM-DD') AS m FROM leave_requests WHERE batch_id=$1 ORDER BY work_date",[batch.batchId])
    assert.deepEqual(rows.rows.map(r=>r.d),expected)
    assert.ok(rows.rows.every(r=>r.m===r.d.slice(0,7)+'-01'))
    await assert.rejects(apply({workDate:expected[2]!,leaveType:'UNPAID'}),code('date_already_requested'))
    await assert.rejects(apply({workDate:add(start,-1),toDate:add(start,1),leaveType:'UNPAID'}),code('date_already_requested'))

    // Batch decision: one call on any row decides every row, with a history row each.
    const listed=(await listLeaveRequests(a,mgr.actor)).filter(r=>r.batchId===batch.batchId)
    assert.equal(listed.length,expected.length)
    await tx(()=>decidePaidLeave(a,mgr.actor,{id:listed[3]!.id,decision:'APPROVE'}))
    assert.ok((await listLeaveRequests(a,mgr.actor)).filter(r=>r.batchId===batch.batchId).every(r=>r.status==='APPROVED'))
    assert.equal((await a.query('SELECT count(*)::int AS n FROM leave_decisions WHERE request_id IN (SELECT id FROM leave_requests WHERE batch_id=$1)',[batch.batchId])).rows[0].n,expected.length)

    // Short leave must sit inside the 9:30-18:30 shift and needs a start time.
    const sm=await person('Short')
    const shortDay=workday(add(today,2))
    const sapply=(input:Record<string,unknown>)=>tx(()=>applyForPaidLeave(a,sm.actor,{workDate:shortDay,note:'Dentist',leaveType:'SHORT',shortHours:2,...input}))
    await assert.rejects(sapply({}),code('invalid_short_start'))
    await assert.rejects(sapply({shortStart:'9:5'}),code('invalid_short_start'))
    await assert.rejects(sapply({shortStart:'09:00'}),code('short_outside_shift'))
    await assert.rejects(sapply({shortStart:'17:00'}),code('short_outside_shift'))
    await sapply({shortStart:'16:30'})
    assert.equal((await listLeaveRequests(a,sm.actor)).find(r=>r.leaveType==='SHORT')?.shortStart,'16:30')

    // Attachments, with Storage stubbed.
    process.env.NEXT_PUBLIC_SUPABASE_URL='https://synthetic.test'; process.env.SUPABASE_SECRET_KEY='synthetic-key'
    globalThis.fetch=(async (url:string,init:RequestInit)=>{
      if (url.includes('/object/upload/sign/')) return new Response(JSON.stringify({url:'/object/upload/sign/leave-attachments/p?token=t'}))
      if (url.includes('/object/sign/')) return new Response(JSON.stringify({signedURL:'/object/sign/leave-attachments/p?token=t'}))
      if (init.method==='GET') return new Response(new TextEncoder().encode('%PDF-1.7'),{status:206,headers:{'content-range':'bytes 0-7/100'}})
      return new Response('{}')
    }) as typeof fetch
    const paid=await tx(()=>applyForPaidLeave(a,sm.actor,{workDate:workday(add(shortDay,1)),note:'Trip',leaveType:'PAID'}))
    assert.equal(paid.batchId,null)
    await assert.rejects(attachmentUploadUrl(a,other.actor,paid.id),code('attachment_not_allowed'))
    await assert.rejects(confirmAttachment(a,other.actor,paid.id),code('attachment_not_allowed'))
    await assert.rejects(attachmentUploadUrl(a,emp.actor,listed[0]!.id),code('attachment_not_allowed'))  // decided
    await assert.rejects(attachmentDownloadUrl(a,sm.actor,paid.id),code('attachment_not_found'))
    assert.match((await attachmentUploadUrl(a,sm.actor,paid.id)).uploadUrl,/^https:\/\/synthetic\.test\/storage\/v1\//)
    await confirmAttachment(a,sm.actor,paid.id)
    assert.equal((await listLeaveRequests(a,sm.actor)).find(r=>r.id===paid.id)?.hasAttachment,true)
    assert.match((await attachmentDownloadUrl(a,sm.actor,paid.id)).url,/^https:\/\/synthetic\.test/)
    await assert.rejects(attachmentDownloadUrl(a,other.actor,paid.id),code('attachment_not_allowed'))
    const gbOp=await person('Gb Op')
    await a.query("UPDATE access_employees SET company='GROWBRO' WHERE id=$1",[gbOp.id])
    await a.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')",[gbOp.id])
    await assert.rejects(attachmentDownloadUrl(a,await resolveAuthenticatedSubject(a,{authProvider:'issuer',authSubject:gbOp.id}),paid.id),code('attachment_not_allowed'))
    // One attachment covers the whole batch, whichever row it is confirmed through.
    const pending=await person('Pending')
    await a.query('INSERT INTO access_manager_reports(manager_id,report_id) VALUES ($1,$2)',[mgr.id,pending.id])
    for (const m of months) await a.query('INSERT INTO leave_balances(employee_id,month_start,reserved) VALUES ($1,$2,1) ON CONFLICT DO NOTHING',[pending.id,m])
    const pb=await tx(()=>applyForPaidLeave(a,pending.actor,{workDate:start,toDate:end,note:'Away',leaveType:'UNPAID'}))
    await confirmAttachment(a,pending.actor,(await listLeaveRequests(a,pending.actor))[2]!.id)
    assert.ok((await listLeaveRequests(a,pending.actor)).filter(r=>r.batchId===pb.batchId).every(r=>r.hasAttachment))
    assert.match((await attachmentDownloadUrl(a,mgr.actor,pb.id)).url,/^https:\/\/synthetic\.test/)

    // Past dates count against their own month: last month's paid day and short hours go down, this month's do not.
    const pa=await person('Past'), past=(input:Record<string,unknown>&{workDate:string})=>tx(()=>applyForPaidLeave(a,pa.actor,{note:'Forgot',...input}))
    const p1=workday(lastFirst), p2=workday(add(p1,1)), p3=workday(add(p2,1)), p4=workday(add(p3,1)), p5=workday(add(p4,1))
    await past({workDate:p1,leaveType:'PAID'})
    await assert.rejects(past({workDate:p2,leaveType:'PAID'}),code('no_paid_day_available'))
    for (const [d,h] of [[p2,3],[p3,3],[p4,1.5]] as const) await past({workDate:d,leaveType:'SHORT',shortHours:h,shortStart:'10:00'})
    await assert.rejects(past({workDate:p5,leaveType:'SHORT',shortHours:1,shortStart:'10:00'}),code('short_leave_limit'))
    const left=async (day?:string)=>{const b=await getLeaveBalance(a,pa.actor,day);return [b.month,b.available,b.shortHoursLeft]}
    assert.deepEqual(await left(p5),[lastFirst.slice(0,7),0,0.5])
    // To the minute: 7 of the last 30 minutes, then 23 fit and 24 do not.
    await past({workDate:p5,leaveType:'SHORT',shortHours:7/60,shortStart:'10:13'})
    const p6=workday(add(p5,1))
    await assert.rejects(past({workDate:p6,leaveType:'SHORT',shortHours:24/60,shortStart:'11:41'}),code('short_leave_limit'))
    await past({workDate:p6,leaveType:'SHORT',shortHours:23/60,shortStart:'11:41'})
    assert.deepEqual(await left(p6),[lastFirst.slice(0,7),0,0])
    assert.deepEqual((await listLeaveRequests(a,pa.actor)).filter(r=>r.workDate>=p5).map(r=>[Math.round(r.shortHours!*60),r.shortStart]),[[23,'11:41'],[7,'10:13']])
    assert.deepEqual(await left(),[today.slice(0,7),1,8])
    await assert.rejects(left('soon'),code('invalid_date'))

    // Several dates in one request, each with its own full-day type: all or none, decided together.
    const mx=await person('Mixed'), pick=(days:unknown,more={})=>tx(()=>applyForPaidLeave(a,mx.actor,{note:'Trip',days,...more}))
    const day=(date:string,leaveType:string)=>({date,leaveType})
    await assert.rejects(pick([]),code('invalid_date'))
    await assert.rejects(pick([null]),code('invalid_leave_type'))
    await assert.rejects(pick([day(p1,'SHORT')]),code('invalid_leave_type'))
    await assert.rejects(pick([day(p1,'PAID'),day(p1,'UNPAID')]),code('invalid_date'))
    await assert.rejects(pick([day(p1,'PAID')],{portion:'FIRST_HALF'}),code('invalid_portion'))
    await assert.rejects(pick(Array.from({length:32},(_,i)=>day(add(p1,i),'UNPAID'))),code('range_too_long'))
    await assert.rejects(pick([day(before,'PAID'),day(p1,'PAID')]),code('date_out_of_window'))
    await assert.rejects(pick([day(p1,'PAID'),day(sunday,'UNPAID')]),code('not_scheduled_work_date'))
    await assert.rejects(pick([day(p1,'PAID'),day(p3,'PAID')]),code('no_paid_day_available'))
    await assert.rejects(pick([day(p1,'UNPAID'),day(p3,'UNPAID')]),code('paid_leave_available'))
    await assert.rejects(pick([day(p1,'PAID'),day(p3,'OPTIONAL')]),code('not_restricted_holiday'))
    assert.equal((await listLeaveRequests(a,mx.actor)).length,0)
    // Two restricted holidays: only one can be the optional holiday.
    const office=randomUUID()
    await a.query('INSERT INTO access_sites(id,name) VALUES ($1,$2)',[office,'Office'])
    for (const d of [p4,p5]) await a.query(`INSERT INTO schedule_holidays(id,site_id,shift_id,holiday_date,name,classification)
      VALUES ($1,$2,'6f1d0c1e-5a52-4f0e-9a39-0a1b8f3c2d01',$3,'Festival','RESTRICTED')`,[randomUUID(),office,d])
    await assert.rejects(pick([day(p4,'OPTIONAL'),day(p5,'OPTIONAL')]),code('optional_holiday_used'))
    // Dates apart and out of order: one paid, one unpaid, one optional.
    const mixed=await pick([day(p4,'OPTIONAL'),day(p3,'UNPAID'),day(p1,'PAID')])
    assert.deepEqual(mixed.days,[p1,p3,p4])
    const mine=async ()=>(await listLeaveRequests(a,mx.actor)).filter(r=>r.batchId===mixed.batchId).sort((x,y)=>x.workDate.localeCompare(y.workDate)).map(r=>[r.workDate,r.leaveType,r.status])
    assert.deepEqual(await mine(),[[p1,'PAID','PENDING'],[p3,'UNPAID','PENDING'],[p4,'OPTIONAL','PENDING']])
    const cal=await getLeaveDays(a,mx.actor), on=(d:string)=>cal.days.find(x=>x.date===d)
    assert.deepEqual([cal.days[0]!.date,cal.days.at(-1)!.date,cal.paidLeft[lastFirst.slice(0,7)],cal.paidLeft[today.slice(0,7)]],[lastFirst,add(today,60),0,1])
    assert.deepEqual([on(p1)!.state,on(p2)!.state,on(sunday)!.state,on(p5)!.optional],['leave','open','off',p5.slice(0,4)!==p4.slice(0,4)])
    // Rejecting any row rejects all and gives the paid day back; the dates open up again.
    await a.query('INSERT INTO access_manager_reports(manager_id,report_id) VALUES ($1,$2)',[mgr.id,mx.id])
    await tx(()=>decidePaidLeave(a,mgr.actor,{id:mixed.id,decision:'REJECT',reason:'Busy'}))
    assert.ok((await mine()).every(r=>r[2]==='REJECTED'))
    assert.equal((await getLeaveDays(a,mx.actor)).paidLeft[lastFirst.slice(0,7)],1)
    assert.equal((await pick([day(p1,'PAID')])).batchId,null)

    // Who sees a request: the default manager for everyone without one, otherwise only the manager set for that person.
    const rajul=await person('Rajul'), lead=await person('Lead'), lead2=await person('Other lead'), one=await person('One'), two=await person('Two')
    await a.query("UPDATE access_companies SET default_manager_id=$1 WHERE code='ELT'",[rajul.id])
    await a.query('INSERT INTO access_manager_reports(manager_id,report_id) VALUES ($1,$2),($3,$4)',[lead.id,one.id,lead2.id,emp.id])
    const ask=async (p:typeof one)=>(await tx(()=>applyForPaidLeave(a,p.actor,{note:'Trip',days:[day(p1,'PAID')]}))).id
    const oneId=await ask(one), twoId=await ask(two), rajulId=await ask(rajul)
    const sees=async (p:typeof one)=>(await listLeaveRequests(a,p.actor)).filter(r=>[oneId,twoId,rajulId].includes(r.id)&&!r.mine).map(r=>r.id)
    assert.deepEqual([await sees(rajul),await sees(lead),await sees(lead2)],[[twoId],[oneId],[]])
    await a.query("UPDATE leave_requests SET attachment_path='x' WHERE id=$1",[oneId])
    assert.ok((await attachmentDownloadUrl(a,lead.actor,oneId)).url)
    for (const p of [rajul,lead2]) {
      await assert.rejects(attachmentDownloadUrl(a,p.actor,oneId),code('attachment_not_allowed'))
      await assert.rejects(tx(()=>decidePaidLeave(a,p.actor,{id:oneId,decision:'APPROVE',reason:'x'})),AccessDeniedError)
    }
    await tx(()=>decidePaidLeave(a,lead.actor,{id:oneId,decision:'APPROVE'}))
    // A decided request stays with the team, not among the manager's own.
    assert.deepEqual((await listLeaveRequests(a,lead.actor)).map(r=>[r.id,r.mine,r.canDecide]),[[oneId,false,false]])
    // A manager who leaves hands over to the default manager.
    await a.query('UPDATE access_employees SET active=false WHERE id=$1',[lead.id])
    assert.deepEqual((await sees(rajul)).sort(),[oneId,twoId].sort())
  } finally {
    globalThis.fetch=realFetch
    for (const [k,v] of [['NEXT_PUBLIC_SUPABASE_URL',env.url],['SUPABASE_SECRET_KEY',env.key]] as const) { if (v===undefined) delete process.env[k]; else process.env[k]=v }
    await a.query('ROLLBACK').catch(()=>{})
    await a.query('RESET search_path').catch(()=>{})
    await a.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    await a.end()
  }
})
