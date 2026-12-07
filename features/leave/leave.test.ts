// PURPOSE: Exercise monthly credit, concurrent requests, scoped decisions, and overrides on PostgreSQL.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { AccessMfaRequiredError, resolveAuthenticatedSubject } from '../access/access.ts'
import { applyForPaidLeave, decidePaidLeave, getLeaveBalance, LeaveError, listLeaveRequests } from './leave.ts'

test('monthly paid day is reserved once and only scoped actors decide it',{
  skip: !process.env.LEAVE_TEST_DATABASE_URL && 'Set LEAVE_TEST_DATABASE_URL for PostgreSQL test',
},async t=>{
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
    for (const f of ['../access/migrations/008_joined_on.sql','./migrations/003_policy.sql']) await a.query(await readFile(fileURLToPath(new URL(f,import.meta.url)),'utf8'))
    const today=(await a.query("SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS d")).rows[0].d as string
    const next=new Date(Date.parse(today+'T00:00:00Z')+86400000).toISOString().slice(0,10)
    if (next.slice(0,7)!==today.slice(0,7)) {t.skip('No future date remains in current month');return}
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
    await assert.rejects(tx(a,()=>decidePaidLeave(a,managerActor,{id,decision:'REJECT'})),
      (error:unknown)=>error instanceof LeaveError && error.code==='reason_required')
    await tx(a,()=>decidePaidLeave(a,managerActor,{id,decision:'APPROVE'}))
    assert.deepEqual(await getLeaveBalance(a,employeeActor),{
      month:today.slice(0,7),credit:1,available:0,reserved:0,used:1,shortHoursLeft:8,optionalHolidayLeft:1,optionalHolidayFrom:null})
    await assert.rejects(tx(a,()=>decidePaidLeave(a,managerActor,{id,decision:'REJECT',reason:'Late'})),
      (error:unknown)=>error instanceof LeaveError && error.code==='manager_cannot_override')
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
    await assert.rejects(apply({workDate:d3,leaveType:'SHORT',shortHours:1,portion:'FIRST_HALF'}),code('invalid_portion'))
    await assert.rejects(apply({workDate:d3,leaveType:'SHORT',shortHours:3}),code('invalid_short_hours'))
    // Six of the month's eight hours are already taken.
    await a.query('INSERT INTO leave_work_dates(employee_id,work_date) VALUES ($1,$2)',[policy,monthStart])
    for (let i=0;i<3;i++) await a.query(`INSERT INTO leave_requests(id,employee_id,month_start,work_date,status,note,leave_type,short_hours)
      VALUES ($1,$2,$3,$3,'APPROVED','x','SHORT',2)`,[randomUUID(),policy,monthStart])
    await apply({workDate:d3,leaveType:'SHORT',shortHours:2})
    assert.equal((await getLeaveBalance(a,me)).shortHoursLeft,0)
    await assert.rejects(apply({workDate:d4,leaveType:'SHORT',shortHours:1}),code('short_leave_limit'))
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
