// PURPOSE: Exercise monthly credit, concurrent requests, scoped decisions, and overrides on PostgreSQL.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { AccessDeniedError, AccessMfaRequiredError, resolveAuthenticatedSubject } from '../access/access.ts'
import { applyForPaidLeave, attachmentDownloadUrl, attachmentUploadUrl, cancelLeave, confirmAttachment, decidePaidLeave, getLeaveBalance, leaveCalendar, LeaveError, listLeaveRequests } from './leave.ts'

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
    for (const f of ['../access/migrations/002_employee_code.sql','../access/migrations/003_signup_requests.sql','../access/migrations/008_joined_on.sql','../access/migrations/009_company.sql','../access/migrations/011_default_manager.sql','./migrations/003_policy.sql','./migrations/004_leave_more.sql','./migrations/005_short_leave_halves.sql','./migrations/006_cancelled.sql','./migrations/007_short_leave_minutes.sql','../schedule/migrations/005_policy_day.sql','../schedule/migrations/006_employee_timings.sql','../attendance/migrations/001_punches.sql','../corrections/migrations/001_corrections.sql']) await a.query(await readFile(fileURLToPath(new URL(f,import.meta.url)),'utf8'))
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
    // Only the reporting manager: an Admin or HR who is not theirs neither sees nor decides it, until they become the manager.
    for (const other of [adminActor,hrActor]) {
      assert.ok(!(await listLeaveRequests(a,other)).some(r=>r.id===id))
      await assert.rejects(tx(a,()=>decidePaidLeave(a,other,{id,decision:'REJECT',reason:'Not mine'})),AccessDeniedError)
    }
    await a.query('UPDATE access_manager_reports SET active=false WHERE report_id=$1',[employee])
    await a.query('INSERT INTO access_manager_reports(manager_id,report_id) VALUES ($1,$2)',[hr,employee])
    assert.ok(!(await listLeaveRequests(a,managerActor)).some(r=>r.id===id))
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
      await tx(a,()=>decidePaidLeave(a,hrActor,{id:unpaid.id,decision:'APPROVE',reason:'ok'}))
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
    await assert.rejects(apply({workDate:d3,leaveType:'SHORT',shortHours:2+1/60,shortStart:'10:00'}),code('invalid_short_hours'))
    await assert.rejects(apply({workDate:d3,leaveType:'SHORT',shortHours:0.51,shortStart:'10:00'}),code('invalid_short_hours'))
    await assert.rejects(apply({workDate:d3,leaveType:'SHORT',shortHours:0,shortStart:'10:00'}),code('invalid_short_hours'))
    // 6 h 50 min of the month's eight hours are already taken: 70 minutes are left, to the minute.
    await a.query('INSERT INTO leave_work_dates(employee_id,work_date) VALUES ($1,$2)',[policy,monthStart])
    for (const h of [2,2,1.5,80/60]) await a.query(`INSERT INTO leave_requests(id,employee_id,month_start,work_date,status,note,leave_type,short_hours)
      VALUES ($1,$2,$3,$3,'APPROVED','x','SHORT',$4)`,[randomUUID(),policy,monthStart,h])
    assert.equal((await getLeaveBalance(a,me)).shortHoursLeft,70/60)
    await assert.rejects(apply({workDate:d3,leaveType:'SHORT',shortHours:71/60,shortStart:'10:00'}),code('short_leave_limit'))
    await apply({workDate:d3,leaveType:'SHORT',shortHours:70/60,shortStart:'10:00'})
    assert.equal((await getLeaveBalance(a,me)).shortHoursLeft,0)
    await assert.rejects(apply({workDate:d4,leaveType:'SHORT',shortHours:1/60,shortStart:'10:00'}),code('short_leave_limit'))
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
      '../access/migrations/008_joined_on.sql','../access/migrations/009_company.sql','../access/migrations/011_default_manager.sql','./migrations/003_policy.sql','./migrations/004_leave_more.sql','./migrations/005_short_leave_halves.sql','./migrations/006_cancelled.sql','./migrations/007_short_leave_minutes.sql','../schedule/migrations/005_policy_day.sql','../schedule/migrations/006_employee_timings.sql','../attendance/migrations/001_punches.sql','../corrections/migrations/001_corrections.sql'])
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
    await assert.rejects(sapply({shortHours:0.5,shortStart:'10:00'}),code('date_already_requested'))  // one a day
    await assert.rejects(tx(()=>applyForPaidLeave(a,sm.actor,{workDate:shortDay,note:'x',leaveType:'PAID',portion:'FIRST_HALF'})),code('date_already_requested'))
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

    // Past dates: yesterday (short leave) and the first working day of last month (paid) are allowed.
    const pa=await person('Past')
    let yesterday=add(today,-1); while (dow(yesterday)===0) yesterday=add(yesterday,-1)
    await tx(()=>applyForPaidLeave(a,pa.actor,{workDate:yesterday,note:'Forgot',leaveType:'SHORT',shortHours:1,shortStart:'10:00'}))
    const firstDay=workday(lastFirst)
    await tx(()=>applyForPaidLeave(a,pa.actor,{workDate:firstDay,note:'Forgot',leaveType:'PAID'}))

    // Acting for someone: ADMIN (or the reporting manager, below), same company, reason required, approved and logged, window and optional wait skipped.
    const adm=await person('Adm'), tgt=await person('Target'), hrp=await person('Hr')
    await a.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')",[adm.id])
    await a.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'HR')",[hrp.id])
    const admA=await resolveAuthenticatedSubject(a,{authProvider:'issuer',authSubject:adm.id,aal:'aal1'})
    const hrA=await resolveAuthenticatedSubject(a,{authProvider:'issuer',authSubject:hrp.id,aal:'aal2'})
    const gbA=await resolveAuthenticatedSubject(a,{authProvider:'issuer',authSubject:gbOp.id,aal:'aal1'})
    const forTgt=(actor:typeof admA,input:Record<string,unknown>&{workDate:string})=>tx(()=>applyForPaidLeave(a,actor,{note:'',leaveType:'PAID',forEmployeeId:tgt.id,reason:'Told by phone',...input}))
    await assert.rejects(forTgt(hrA,{workDate:before}),code('admin_only'))
    await assert.rejects(forTgt(emp.actor,{workDate:before}),code('admin_only'))
    await assert.rejects(forTgt(gbA,{workDate:before}),AccessDeniedError)
    await assert.rejects(forTgt(admA,{workDate:before,reason:'  '}),code('reason_required'))
    await assert.rejects(forTgt(admA,{workDate:before,reason:'x'.repeat(501)}),code('invalid_note'))
    await assert.rejects(forTgt(admA,{workDate:before,forEmployeeId:adm.id}),code('self_decision_forbidden'))
    await assert.rejects(forTgt(admA,{workDate:before,forEmployeeId:'nope'}),code('invalid_id'))
    await assert.rejects(forTgt(admA,{workDate:sunday}),code('not_scheduled_work_date'))
    const old=workday(add(before,-3))
    const made=await forTgt(admA,{workDate:old})
    const row=(await listLeaveRequests(a,tgt.actor))[0]!
    assert.deepEqual([row.id,row.status,row.decidedBy,row.decisionReason,row.note],[made.id,'APPROVED','Adm','Told by phone','Told by phone'])
    const logged=await a.query('SELECT actor_employee_id,from_status,to_status,is_override,reason FROM leave_decisions WHERE request_id=$1',[made.id])
    assert.deepEqual(logged.rows,[{actor_employee_id:adm.id,from_status:'PENDING',to_status:'APPROVED',is_override:true,reason:'Told by phone'}])
    const bal=await a.query('SELECT reserved::float8 AS r,used::float8 AS u FROM leave_balances WHERE employee_id=$1 AND month_start=$2',[tgt.id,old.slice(0,7)+'-01'])
    assert.deepEqual(bal.rows,[{r:0,u:1}])
    await assert.rejects(forTgt(admA,{workDate:old,leaveType:'UNPAID'}),code('date_already_requested'))
    await assert.rejects(forTgt(admA,{workDate:workday(add(old,1))}),code('no_paid_day_available'))
    // The optional-holiday wait does not bind an Admin.
    const fest=workday(add(today,3)), site=randomUUID()
    await a.query('INSERT INTO access_sites(id,name) VALUES ($1,$2)',[site,'Office'])
    await a.query(`INSERT INTO schedule_holidays(id,site_id,shift_id,holiday_date,name,classification)
      VALUES ($1,$2,'6f1d0c1e-5a52-4f0e-9a39-0a1b8f3c2d01',$3,'Festival','RESTRICTED')`,[randomUUID(),site,fest])
    await a.query('UPDATE access_employees SET joined_on=$2 WHERE id=$1',[tgt.id,today])
    await assert.rejects(tx(()=>applyForPaidLeave(a,tgt.actor,{workDate:fest,note:'Mine',leaveType:'OPTIONAL'})),code('optional_holiday_not_yet'))
    assert.equal((await forTgt(admA,{workDate:fest,leaveType:'OPTIONAL'})).days[0],fest)
    // A reporting manager acts for their own people only, never for themselves.
    const byMgr=(id:string,workDate=old)=>tx(()=>applyForPaidLeave(a,mgr.actor,{workDate,leaveType:'PAID',forEmployeeId:id,reason:'Called me'}))
    const forEmp=await byMgr(emp.id)
    assert.equal((await listLeaveRequests(a,mgr.actor,emp.id)).find(r=>r.id===forEmp.id)?.status,'APPROVED')
    assert.match((await attachmentUploadUrl(a,mgr.actor,forEmp.id)).uploadUrl,/^https:/)
    assert.equal((await getLeaveBalance(a,mgr.actor,emp.id)).credit,1)
    await assert.rejects(byMgr(tgt.id),code('admin_only'))
    await assert.rejects(byMgr(mgr.id),code('self_decision_forbidden'))
    await assert.rejects(listLeaveRequests(a,mgr.actor,tgt.id),code('admin_only'))
    // The Admin who filed may attach a document to the approved request; another Admin and HR may not.
    const adm2=await person('Adm2'); await a.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')",[adm2.id])
    const adm2A=await resolveAuthenticatedSubject(a,{authProvider:'issuer',authSubject:adm2.id,aal:'aal1'})
    assert.match((await attachmentUploadUrl(a,admA,made.id)).uploadUrl,/^https:\/\/synthetic\.test\/storage\/v1\//)
    await assert.rejects(attachmentUploadUrl(a,adm2A,made.id),code('attachment_not_allowed'))
    await assert.rejects(attachmentUploadUrl(a,hrA,made.id),code('attachment_not_allowed'))
    // Reading someone's requests and balance: ADMIN or HR of that company only.
    assert.equal((await listLeaveRequests(a,hrA,tgt.id)).length,2)
    assert.equal((await getLeaveBalance(a,admA,tgt.id)).used,0)
    await assert.rejects(listLeaveRequests(a,emp.actor,tgt.id),code('admin_only'))
    await assert.rejects(listLeaveRequests(a,gbA,tgt.id),AccessDeniedError)
    await assert.rejects(getLeaveBalance(a,hrA,tgt.id),code('admin_only'))
  } finally {
    globalThis.fetch=realFetch
    for (const [k,v] of [['NEXT_PUBLIC_SUPABASE_URL',env.url],['SUPABASE_SECRET_KEY',env.key]] as const) { if (v===undefined) delete process.env[k]; else process.env[k]=v }
    await a.query('ROLLBACK').catch(()=>{})
    await a.query('RESET search_path').catch(()=>{})
    await a.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    await a.end()
  }
})

test('picked days, halves of one day, cancelling, and the default manager',{
  skip: !process.env.LEAVE_TEST_DATABASE_URL && 'Set LEAVE_TEST_DATABASE_URL for PostgreSQL test',
},async ()=>{
  const pg=await import('pg')
  const schema='leave_pick_'+randomUUID().replaceAll('-','')
  const clients=[0,1].map(()=>new pg.default.Client({connectionString:process.env.LEAVE_TEST_DATABASE_URL}))
  const [a,b]=clients as [InstanceType<typeof pg.default.Client>,InstanceType<typeof pg.default.Client>]
  await Promise.all(clients.map(c=>c.connect()))
  try {
    await a.query(`CREATE SCHEMA "${schema}"`)
    for (const c of clients) await c.query(`SET search_path TO "${schema}"`)
    for (const f of ['../access/migrations/001_access.sql','../access/migrations/002_employee_code.sql','../access/migrations/003_signup_requests.sql','./migrations/001_paid_leave.sql','./migrations/002_leave_type.sql','../schedule/migrations/001_schedule.sql',
      '../access/migrations/008_joined_on.sql','../access/migrations/009_company.sql','../access/migrations/011_default_manager.sql','./migrations/003_policy.sql','./migrations/004_leave_more.sql','./migrations/005_short_leave_halves.sql','./migrations/006_cancelled.sql','./migrations/007_short_leave_minutes.sql','../schedule/migrations/005_policy_day.sql','../schedule/migrations/006_employee_timings.sql','../attendance/migrations/001_punches.sql','../corrections/migrations/001_corrections.sql'])
      await a.query(await readFile(fileURLToPath(new URL(f,import.meta.url)),'utf8'))
    const person=async(name:string,role?:'ADMIN')=>{
      const id=randomUUID()
      await a.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)',[id,name])
      await a.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)',['issuer',id,id])
      if (role) await a.query('INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,$2)',[id,role])
      return {id,actor:await resolveAuthenticatedSubject(a,{authProvider:'issuer',authSubject:id,aal:'aal1'})}
    }
    async function tx<T>(work:()=>Promise<T>,c=a):Promise<T> {
      await c.query('BEGIN')
      try {const r=await work();await c.query('COMMIT');return r}
      catch(error) {await c.query('ROLLBACK');throw error}
    }
    const code=(c:string)=>(error:unknown)=>error instanceof LeaveError && error.code===c
    const emp=await person('Emp'), boss=await person('Boss','ADMIN'), admin=await person('Admin','ADMIN'), lead=await person('Lead')

    // Next month: always inside the window, with a full paid day, whatever today is.
    const calendar=await leaveCalendar(a,emp.actor)
    const next=Object.keys(calendar.paidLeft)[2]!
    const free=calendar.days.filter(d=>d.date.startsWith(next)&&d.state==='open').map(d=>d.date)
    const [d1,d2,d3,d4]=free as [string,string,string,string]
    assert.equal(calendar.paidLeft[next],1)
    assert.ok(calendar.days.some(d=>d.state==='off'))
    // A holiday comes with its name, for the apply form.
    const site=randomUUID(), holiday=randomUUID()
    await a.query('INSERT INTO access_sites(id,name) VALUES ($1,$2)',[site,'Holiday site'])
    await a.query(`INSERT INTO schedule_holidays(id,site_id,shift_id,holiday_date,name,classification)
      SELECT $1,$2,id,$3,'Founders Day','HOLIDAY' FROM schedule_shifts WHERE id='6f1d0c1e-5a52-4f0e-9a39-0a1b8f3c2d01'`,[holiday,site,d1])
    assert.deepEqual((await leaveCalendar(a,emp.actor)).days.find(d=>d.date===d1),{date:d1,state:'holiday',name:'Founders Day'})
    await a.query('UPDATE schedule_holidays SET removed_at=now() WHERE id=$1',[holiday])
    const day=(date:string,leaveType:string,portion='FULL')=>({date,leaveType,portion})
    const pick=(days:unknown)=>tx(()=>applyForPaidLeave(a,emp.actor,{days,note:'Trip'}))
    await assert.rejects(pick([]),code('invalid_days'))
    await assert.rejects(pick([day(d1,'PAID'),day(d1,'UNPAID')]),code('invalid_days'))
    await assert.rejects(pick([day(d1,'SHORT')]),code('invalid_leave_type'))
    await assert.rejects(pick([day(d1,'PAID'),day(d2,'PAID')]),code('no_paid_day_available'))
    await assert.rejects(pick([day(d1,'UNPAID'),day(d2,'UNPAID')]),code('paid_leave_available'))
    await assert.rejects(pick([day(d1,'PAID','FIRST_HALF'),day(d2,'UNPAID')]),code('paid_leave_available'))
    await assert.rejects(pick([day(calendar.days.find(d=>d.state==='off'&&d.date.startsWith(next))!.date,'PAID')]),code('not_scheduled_work_date'))
    const left=async()=>(await leaveCalendar(a,emp.actor)).paidLeft[next]
    assert.equal(await left(),1)  // refused requests hold nothing
    // Paid first, then unpaid, days apart, one with a half: one batch.
    const made=await pick([day(d4,'UNPAID','SECOND_HALF'),day(d1,'PAID'),day(d3,'UNPAID')])
    assert.deepEqual(made.days,[d1,d3,d4])
    const mine=async()=>(await listLeaveRequests(a,emp.actor)).filter(r=>r.batchId===made.batchId).sort((x,y)=>x.workDate.localeCompare(y.workDate))
    assert.deepEqual((await mine()).map(r=>[r.workDate,r.leaveType,r.portion]),[[d1,'PAID','FULL'],[d3,'UNPAID','FULL'],[d4,'UNPAID','SECOND_HALF']])
    assert.equal(await left(),0)
    assert.equal((await leaveCalendar(a,emp.actor)).days.find(d=>d.date===d3)?.state,'requested')

    // Nobody set and no default: any Admin of the company. With a default manager: only them. With a manager set: only that one.
    const sees=async(p:typeof emp)=>(await listLeaveRequests(a,p.actor)).some(r=>r.batchId===made.batchId)
    assert.deepEqual([await sees(boss),await sees(admin),await sees(lead)],[true,true,false])
    await a.query("UPDATE access_companies SET default_manager_id=$1 WHERE code='ELT'",[boss.id])
    assert.deepEqual([await sees(boss),await sees(admin),await sees(lead)],[true,false,false])
    await a.query('INSERT INTO access_manager_reports(manager_id,report_id) VALUES ($1,$2)',[lead.id,emp.id])
    assert.deepEqual([await sees(boss),await sees(admin),await sees(lead)],[false,false,true])
    // A manager who left does not hold requests up; the default manager's own requests go to the other Admins.
    await a.query('UPDATE access_employees SET active=false WHERE id=$1',[lead.id])
    assert.equal(await sees(boss),true)
    const own=await tx(()=>applyForPaidLeave(a,boss.actor,{days:[day(d1,'PAID')],note:'Mine'}))
    assert.ok((await listLeaveRequests(a,admin.actor)).some(r=>r.id===own.id&&r.canDecide))

    // Cancel while pending: own only; the whole request goes, the paid day comes back and the dates are free again.
    await assert.rejects(tx(()=>cancelLeave(a,admin.actor,made.id)),AccessDeniedError)
    await tx(()=>cancelLeave(a,emp.actor,made.id))
    assert.ok((await mine()).every(r=>r.status==='CANCELLED'&&!r.canDecide&&!r.canOverride))
    assert.equal(await left(),1)
    await assert.rejects(tx(()=>cancelLeave(a,emp.actor,made.id)),code('request_cancelled'))
    await assert.rejects(tx(()=>decidePaidLeave(a,boss.actor,{id:made.id,decision:'APPROVE',reason:'Late'})),code('request_cancelled'))
    // Approved leave still ahead can be cancelled too: the paid day comes back and the step is logged from APPROVED.
    const again=await pick([day(d1,'PAID')])
    await tx(()=>decidePaidLeave(a,boss.actor,{id:again.id,decision:'APPROVE',reason:'ok'}))
    assert.equal(await left(),0)
    await tx(()=>cancelLeave(a,emp.actor,again.id))
    assert.equal(await left(),1)
    assert.deepEqual((await a.query("SELECT from_status FROM leave_decisions WHERE request_id=$1 AND to_status='CANCELLED'",[again.id])).rows,[{from_status:'APPROVED'}])
    // Some days of an approved request, one of them past: only named days go, past ones never, and what goes leaves the batch.
    const reqs=async(ids:string)=>(await listLeaveRequests(a,emp.actor)).filter(r=>r.batchId===ids).map(r=>r.workDate+' '+r.status).sort()
    const past=calendar.days.filter(d=>d.date<calendar.days.at(-1)!.date&&d.state==='open')[0]!.date  // the start of last month
    const trip=await tx(()=>applyForPaidLeave(a,boss.actor,{days:[day(past,'PAID'),day(d1,'PAID'),day(d3,'UNPAID'),day(d4,'UNPAID')],forEmployeeId:emp.id,reason:'Phone'}))
    await assert.rejects(tx(()=>cancelLeave(a,emp.actor,trip.id,[])),code('invalid_days'))
    await assert.rejects(tx(()=>cancelLeave(a,emp.actor,trip.id,[d2])),code('invalid_days'))
    await assert.rejects(tx(()=>cancelLeave(a,emp.actor,trip.id,[past,d1])),code('leave_already_taken'))
    assert.equal(await left(),0)
    await tx(()=>cancelLeave(a,emp.actor,trip.id,[d1,d3]))
    assert.equal(await left(),1)
    assert.deepEqual(await reqs(trip.batchId!),[past+' APPROVED',d4+' APPROVED'])
    const gone=(await listLeaveRequests(a,emp.actor)).filter(r=>r.status==='CANCELLED'&&[d1,d3].includes(r.workDate)&&r.batchId!==made.batchId&&r.batchId)
    assert.equal(new Set(gone.map(r=>r.batchId)).size,1)
    await tx(()=>cancelLeave(a,emp.actor,trip.id))  // without names: every day still ahead
    assert.deepEqual(await reqs(trip.batchId!),[past+' APPROVED'])
    await assert.rejects(tx(()=>cancelLeave(a,emp.actor,trip.id)),code('leave_already_taken'))
    // First half, then the second half of the same day; a third request or a full day does not fit.
    const half=(leaveType:string,portion:string)=>pick([day(d1,leaveType,portion)])
    const first=await half('PAID','FIRST_HALF')
    assert.deepEqual((await leaveCalendar(a,emp.actor)).days.find(d=>d.date===d1),{date:d1,state:'open',taken:'FIRST_HALF'})
    await assert.rejects(half('PAID','FIRST_HALF'),code('date_already_requested'))
    await assert.rejects(half('PAID','FULL'),code('date_already_requested'))
    await assert.rejects(tx(()=>applyForPaidLeave(a,emp.actor,{workDate:d1,note:'x',leaveType:'SHORT',shortHours:1,shortStart:'10:00'})),code('date_already_requested'))
    const second=await half('PAID','SECOND_HALF')
    assert.deepEqual((await leaveCalendar(a,emp.actor)).days.find(d=>d.date===d1),{date:d1,state:'requested'})
    // Rejected, asked again, then revived: refused, as that half is taken.
    await tx(()=>decidePaidLeave(a,boss.actor,{id:second.id,decision:'REJECT',reason:'no'}))
    const retry=await half('PAID','SECOND_HALF')
    await assert.rejects(tx(()=>decidePaidLeave(a,boss.actor,{id:second.id,decision:'APPROVE',reason:'yes'})),code('date_already_requested'))
    for (const r of [first,retry]) await tx(()=>cancelLeave(a,emp.actor,r.id))
    // Both at once: whoever comes second either works on the new status (cancelling approved leave is allowed) or is refused; the paid day follows.
    const race=await pick([day(d2,'PAID')])
    const raced=await Promise.allSettled([
      tx(()=>cancelLeave(a,emp.actor,race.id)),
      tx(()=>decidePaidLeave(b,boss.actor,{id:race.id,decision:'APPROVE',reason:'ok'}),b)])
    const ended=(await listLeaveRequests(a,emp.actor)).find(r=>r.id===race.id)!.status
    assert.deepEqual([ended,await left()],raced[0]!.status==='fulfilled'?['CANCELLED',1]:['APPROVED',0])
    assert.ok(raced.every(r=>r.status==='fulfilled'||(r.reason instanceof LeaveError&&r.reason.status===409)))
  } finally {
    await Promise.all(clients.map(c=>c.query('ROLLBACK').catch(()=>{})))
    await a.query('RESET search_path').catch(()=>{})
    await a.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    await Promise.all(clients.map(c=>c.end()))
  }
})
