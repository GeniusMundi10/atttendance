// PURPOSE: Verify the 2026 calendar, effective-dated shifts, authorization, audit, and leave integration on PostgreSQL.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { AccessDeniedError, AccessMfaRequiredError, resolveAuthenticatedSubject } from '../access/access.ts'
import { applyForPaidLeave, LeaveError } from '../leave/leave.ts'
import { assignShift, listShiftGrace, readEmployeeTiming, removeHoliday, saveHoliday, saveShift, setEmployeeTiming, setShiftGrace, writeHoliday } from './manage.ts'
import { isWorkingDay, listHolidays, listShifts, readSchedule, ScheduleError, scheduleDays, teamToday } from './schedule.ts'
const read=(path:string)=>readFile(fileURLToPath(new URL(path,import.meta.url)),'utf8')
test('2026 calendar, effective-dated shifts, scope, audit and leave use one schedule',{
  skip: !process.env.SCHEDULE_TEST_DATABASE_URL && 'Set SCHEDULE_TEST_DATABASE_URL for PostgreSQL test',
},async t=>{
  const pg=await import('pg')
  const schema='schedule_test_'+randomUUID().replaceAll('-','')
  const db=new pg.default.Client({connectionString:process.env.SCHEDULE_TEST_DATABASE_URL})
  await db.connect()
  try {
    await db.query(`CREATE SCHEMA "${schema}"`)
    await db.query(`SET search_path TO "${schema}"`)
    for (const f of ['../access/migrations/001_access.sql','../access/migrations/002_employee_code.sql','../access/migrations/003_signup_requests.sql','../leave/migrations/001_paid_leave.sql','../leave/migrations/002_leave_type.sql','../leave/migrations/003_policy.sql','../leave/migrations/004_leave_more.sql','../access/migrations/008_joined_on.sql','../access/migrations/009_company.sql','../access/migrations/011_default_manager.sql','./migrations/001_schedule.sql','./migrations/003_grace.sql','./migrations/006_employee_timings.sql']) await db.query(await read(f))
    const calendar=JSON.parse(await read('./data/holidays-2026.json')) as {location:string,shift:string,holidays:{date:string,name:string,classification:string}[]}
    const site=randomUUID(), otherSite=randomUUID()
    await db.query('INSERT INTO access_sites(id,name) VALUES ($1,$2),($3,$4)',[site,calendar.location,otherSite,'Other site'])
    const [employee,manager,stranger,hr,admin]=[randomUUID(),randomUUID(),randomUUID(),randomUUID(),randomUUID()]
    for (const [id,name] of [[employee,'Employee'],[manager,'Manager'],[stranger,'Stranger'],[hr,'HR'],[admin,'Admin']]) {
      await db.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)',[id,name])
      await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)',['issuer',id,id])
    }
    await db.query('INSERT INTO access_manager_reports(manager_id,report_id) VALUES ($1,$2)',[manager,employee])
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'HR')",[hr])
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')",[admin])
    const subject=(id:string,aal?:string)=>({authProvider:'issuer',authSubject:id,aal})
    const employeeActor=await resolveAuthenticatedSubject(db,subject(employee))
    const managerActor=await resolveAuthenticatedSubject(db,subject(manager))
    const strangerActor=await resolveAuthenticatedSubject(db,subject(stranger))
    await assert.rejects(resolveAuthenticatedSubject(db,subject(hr)),AccessMfaRequiredError)
    const hrActor=await resolveAuthenticatedSubject(db,subject(hr,'aal2'))
    const adminActor=await resolveAuthenticatedSubject(db,subject(admin,'aal1'))
    const general=(await db.query<{id:string}>("SELECT id FROM schedule_shifts WHERE name='General Shift'")).rows[0]!.id
    // Import is idempotent and holds the file's stated site, shift and classification.
    const importAll=async()=>{let changed=0;for (const h of calendar.holidays) if ((await writeHoliday(db,null,{siteId:site,shiftId:general,date:h.date,name:h.name,classification:h.classification,source:'test'})).changed) changed++;return changed}
    assert.equal(await importAll(),15)
    assert.equal(await importAll(),0)
    assert.equal((await db.query("SELECT count(*)::int AS n FROM schedule_holidays WHERE classification='RESTRICTED'")).rows[0].n,6)
    // Before any assignment the employee follows the standard General Shift and its holidays.
    const unassigned=await scheduleDays(db,employee,'2026-11-15','2026-11-16')
    assert.deepEqual(unassigned.map(d=>[d.kind,d.shiftName]),[['WEEKLY_OFF','General Shift'],['WORKING','General Shift']])
    const holiday=calendar.holidays.find((h:{classification:string})=>h.classification==='HOLIDAY')!
    assert.equal((await scheduleDays(db,employee,holiday.date,holiday.date))[0]!.kind,'HOLIDAY')
    await assert.rejects(assignShift(db,employeeActor,{employeeId:employee,siteId:site,shiftId:general,effectiveFrom:'2026-01-01',reason:'self'}),AccessDeniedError)
    await assert.rejects(assignShift(db,managerActor,{employeeId:employee,siteId:site,shiftId:general,effectiveFrom:'2026-01-01',reason:'mgr'}),AccessDeniedError)
    await assert.rejects(assignShift(db,{...hrActor,aal:'aal1'},{employeeId:employee,siteId:site,shiftId:general,effectiveFrom:'2026-01-01',reason:'x'}),AccessDeniedError)
    await assert.rejects(assignShift(db,adminActor,{employeeId:employee,siteId:site,shiftId:general,effectiveFrom:'2026-01-01',reason:' '}),(e:unknown)=>e instanceof ScheduleError && e.code==='reason_required')
    await assert.rejects(assignShift(db,hrActor,{employeeId:employee,siteId:site,shiftId:general,effectiveFrom:'2026-01-01',reason:' '}),(e:unknown)=>e instanceof ScheduleError && e.code==='reason_required')
    await assignShift(db,hrActor,{employeeId:employee,siteId:site,shiftId:general,effectiveFrom:'2026-01-01',reason:'Joined'})
    await assert.rejects(assignShift(db,hrActor,{employeeId:employee,siteId:site,shiftId:general,effectiveFrom:'2026-01-01',reason:'dup'}),(e:unknown)=>e instanceof ScheduleError && e.status===409)
    // Worked examples: Diwali falls on a Sunday; Independence Day on a Saturday; RH days stay working days.
    const days=await scheduleDays(db,employee,'2026-08-15','2026-11-16')
    const day=(d:string)=>days.find(x=>x.date===d)!
    assert.equal(days.length,94)
    assert.deepEqual([day('2026-11-08').kind,day('2026-11-08').weeklyOff,day('2026-11-08').holidayName],['HOLIDAY',true,'Diwali/Deepavali'])
    assert.deepEqual([day('2026-08-15').kind,day('2026-08-15').weeklyOff],['HOLIDAY',false])
    assert.deepEqual([day('2026-11-10').kind,day('2026-11-10').restrictedHoliday],['WORKING','Govardhan Puja'])
    assert.deepEqual([day('2026-11-15').kind,day('2026-11-15').restrictedHoliday],['WEEKLY_OFF','Chhath Puja'])
    assert.deepEqual([day('2026-11-09').kind,day('2026-11-09').startTime,day('2026-11-09').requiredMinutes,day('2026-11-09').halfDayMinutes],['WORKING','09:30',540,270])
    assert.equal(day('2026-11-14').kind,'WORKING') // Saturday is a working day under the supplied General Shift rules
    // Effective dating: a later shift changes only later dates.
    const sat=await saveShift(db,hrActor,{name:'Mon-Fri',startTime:'10:00',requiredMinutes:480,halfDayMinutes:240,weeklyOffDays:[6,7]})
    await assignShift(db,hrActor,{employeeId:employee,siteId:site,shiftId:sat.id,effectiveFrom:'2026-12-01',reason:'Roster change'})
    const dec=await scheduleDays(db,employee,'2026-11-28','2026-12-05')
    assert.equal(dec.find(x=>x.date==='2026-11-28')!.kind,'WORKING')
    assert.equal(dec.find(x=>x.date==='2026-12-05')!.kind,'WEEKLY_OFF')
    assert.equal(dec.find(x=>x.date==='2026-12-05')!.shiftName,'Mon-Fri')
    assert.equal((await scheduleDays(db,employee,'2026-12-25','2026-12-25'))[0]!.kind,'WORKING') // no calendar for the new shift yet
    // Shifts in use are immutable; duplicate names are rejected.
    await assert.rejects(saveShift(db,hrActor,{id:sat.id,name:'Mon-Fri',startTime:'11:00',requiredMinutes:480,halfDayMinutes:240,weeklyOffDays:[7]}),(e:unknown)=>e instanceof ScheduleError && e.code==='shift_in_use')
    await assert.rejects(saveShift(db,hrActor,{name:'Mon-Fri',startTime:'10:00',requiredMinutes:480,halfDayMinutes:240,weeklyOffDays:[7]}),(e:unknown)=>e instanceof ScheduleError && e.code==='shift_name_exists')
    await assert.rejects(saveShift(db,hrActor,{name:'Bad',startTime:'25:00',requiredMinutes:480,halfDayMinutes:240,weeklyOffDays:[7]}),(e:unknown)=>e instanceof ScheduleError && e.code==='invalid_start_time')
    assert.equal((await listShifts(db,employeeActor)).length,2)
    // Scope matches receipts: self, assigned manager and HR may read; a stranger may not.
    await readSchedule(db,employeeActor,{employeeId:employee,from:'2026-11-01',to:'2026-11-30'})
    await readSchedule(db,managerActor,{employeeId:employee,from:'2026-11-01',to:'2026-11-30'})
    await readSchedule(db,hrActor,{employeeId:employee,from:'2026-11-01',to:'2026-11-30'})
    await assert.rejects(readSchedule(db,strangerActor,{employeeId:employee,from:'2026-11-01',to:'2026-11-30'}),AccessDeniedError)
    // Companies: a GROWBRO operator cannot read or assign an ELT employee, nor the reverse; shifts stay shared.
    const [gbHr,gbEmp]=[randomUUID(),randomUUID()]
    for (const [id,name] of [[gbHr,'Gb HR'],[gbEmp,'Gb Emp']]) {
      await db.query("INSERT INTO access_employees(id,display_name,company) VALUES ($1,$2,'GROWBRO')",[id,name])
      await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)',['issuer',id,id])
    }
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'HR')",[gbHr])
    const gbHrActor=await resolveAuthenticatedSubject(db,subject(gbHr,'aal2'))
    await assert.rejects(readSchedule(db,gbHrActor,{employeeId:employee,from:'2026-11-01',to:'2026-11-30'}),AccessDeniedError)
    await assert.rejects(listHolidays(db,gbHrActor,{employeeId:employee,year:2026}),AccessDeniedError)
    await assert.rejects(assignShift(db,gbHrActor,{employeeId:employee,siteId:site,shiftId:general,effectiveFrom:'2026-02-01',reason:'cross'}),(e:unknown)=>e instanceof ScheduleError && e.status===404)
    await assert.rejects(assignShift(db,hrActor,{employeeId:gbEmp,siteId:site,shiftId:general,effectiveFrom:'2026-02-01',reason:'cross'}),(e:unknown)=>e instanceof ScheduleError && e.status===404)
    await assignShift(db,gbHrActor,{employeeId:gbEmp,siteId:site,shiftId:general,effectiveFrom:'2026-02-01',reason:'Joined'})
    await readSchedule(db,gbHrActor,{employeeId:gbEmp,from:'2026-11-01',to:'2026-11-30'})
    assert.equal((await listShifts(db,gbHrActor)).length,2)
    assert.ok(!(await teamToday(db,hrActor,'2026-11-09'))[gbEmp] && !(await teamToday(db,gbHrActor,'2026-11-09'))[employee])
    await assert.rejects(readSchedule(db,employeeActor,{employeeId:employee,from:'2026-11-30',to:'2026-11-01'}),(e:unknown)=>e instanceof ScheduleError && e.code==='invalid_range')
    await assert.rejects(readSchedule(db,employeeActor,{employeeId:employee,from:'2026-02-30',to:'2026-03-01'}),(e:unknown)=>e instanceof ScheduleError && e.code==='invalid_date')
    const maxRange=await readSchedule(db,employeeActor,{employeeId:employee,from:'2026-01-01',to:'2027-01-01'})
    assert.equal(maxRange.length,366) // Maximum includes both endpoints, so a non-leap full year is valid.
    await assert.rejects(readSchedule(db,employeeActor,{employeeId:employee,from:'2026-01-01',to:'2027-01-02'}),(e:unknown)=>e instanceof ScheduleError && e.code==='invalid_range')
    // Late grace: default 10, HR changes it with an audit row, employees never see it.
    await assert.rejects(listShiftGrace(db,employeeActor),AccessDeniedError)
    await assert.rejects(teamToday(db,employeeActor,'2026-11-09'),AccessDeniedError)
    assert.deepEqual(Object.keys(await teamToday(db,managerActor,'2026-11-09')).sort(),[employee,manager].sort()) // a manager: their people and themselves
    await assert.rejects(listShiftGrace(db,managerActor),AccessDeniedError)
    assert.equal((await listShiftGrace(db,hrActor)).find(x=>x.shiftId===general)!.graceMinutes,10)
    for (const bad of [-1,121,1.5,'5',null]) await assert.rejects(setShiftGrace(db,hrActor,{shiftId:general,graceMinutes:bad}),(e:unknown)=>e instanceof ScheduleError && e.code==='invalid_grace')
    await assert.rejects(setShiftGrace(db,hrActor,{shiftId:randomUUID(),graceMinutes:5}),(e:unknown)=>e instanceof ScheduleError && e.code==='unknown_shift' && e.status===404)
    await assert.rejects(setShiftGrace(db,employeeActor,{shiftId:general,graceMinutes:5}),AccessDeniedError)
    assert.deepEqual(await setShiftGrace(db,hrActor,{shiftId:general,graceMinutes:15}),{shiftId:general,graceMinutes:15})
    assert.deepEqual((await db.query("SELECT detail FROM schedule_audit WHERE action='shift.grace'")).rows.map(r=>r.detail),[{from:10,to:15}])
    // 2026-11-08 is a Sunday holiday, 2026-11-15 a plain Sunday, 2026-11-09 a working Monday (employee is on General Shift then).
    const team=(d:string)=>teamToday(db,hrActor,d)
    assert.equal((await team('2026-11-08'))[employee]!.kind,'HOLIDAY')
    assert.equal((await team('2026-11-15'))[employee]!.kind,'WEEKLY_OFF')
    assert.deepEqual((await team('2026-11-09'))[employee],{kind:'WORKING',startTime:'09:30',graceMinutes:15,onLeave:false})
    for (const d of [...days.slice(0,3),...await listShifts(db,employeeActor)]) assert.ok(!('graceMinutes' in d) && !('grace_minutes' in d))
    // Calendar list follows the employee's site and effective shift for each holiday date.
    assert.equal((await listHolidays(db,employeeActor,{employeeId:employee,year:2026})).length,14) // Dec 25 falls under the new shift
    assert.equal((await listHolidays(db,employeeActor,{employeeId:employee,year:2025})).length,0)
    // HR corrections to the calendar keep the original row and audit it.
    const christmas=(await db.query<{id:string}>("SELECT id FROM schedule_holidays WHERE holiday_date='2026-12-25'")).rows[0]!.id
    await assert.rejects(saveHoliday(db,hrActor,{siteId:'bad',shiftId:general,date:'2026-12-25',name:'Christmas',classification:'RESTRICTED'}),(e:unknown)=>e instanceof ScheduleError && e.code==='invalid_id')
    const done=await saveHoliday(db,hrActor,{siteId:site,shiftId:general,date:'2026-12-25',name:'Christmas',classification:'RESTRICTED'})
    assert.equal(done.id!==christmas,true)
    assert.equal((await db.query('SELECT count(*)::int AS n FROM schedule_holidays WHERE holiday_date=\'2026-12-25\'')).rows[0].n,2)
    await removeHoliday(db,hrActor,{id:done.id,reason:'Entered by mistake'})
    await assert.rejects(removeHoliday(db,hrActor,{id:done.id,reason:'again'}),(e:unknown)=>e instanceof ScheduleError && e.status===404)
    await assert.rejects(removeHoliday(db,employeeActor,{id:done.id,reason:'no'}),AccessDeniedError)
    const actions=(await db.query<{action:string}>('SELECT action FROM schedule_audit ORDER BY created_at,id')).rows.map(r=>r.action)
    assert.ok(['SHIFT_CREATED','SHIFT_ASSIGNED','HOLIDAY_ADDED','HOLIDAY_REPLACED','HOLIDAY_REMOVED'].every(a=>actions.includes(a)))
    // Employee-specific timings: an Admin gives one person their own start and end; shift weekly off, holidays and grace still apply.
    const jitesh=randomUUID(), kavita=randomUUID(), gbAdmin=randomUUID()
    for (const [id,name] of [[jitesh,'Jitesh'],[kavita,'Kavita']]) await db.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)',[id,name])
    await db.query("INSERT INTO access_employees(id,display_name,company) VALUES ($1,'Gb Admin','GROWBRO')",[gbAdmin])
    await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)',['issuer',gbAdmin,gbAdmin])
    await db.query("INSERT INTO access_operator_roles(employee_id,role) VALUES ($1,'ADMIN')",[gbAdmin])
    const gbAdminActor=await resolveAuthenticatedSubject(db,subject(gbAdmin,'aal1'))
    const timing=(who:string,startTime:unknown,endTime:unknown,effectiveFrom:string,by=adminActor)=>setEmployeeTiming(db,by,{employeeId:who,startTime,endTime,effectiveFrom})
    await assert.rejects(timing(jitesh,'11:00','17:00','2026-11-09',hrActor),AccessDeniedError) // Admin only, not HR
    await assert.rejects(timing(jitesh,'11:00','17:00','2026-11-09',employeeActor),AccessDeniedError)
    await assert.rejects(readEmployeeTiming(db,hrActor,jitesh),AccessDeniedError)
    await assert.rejects(timing(jitesh,'10:00','18:00','2026-01-05',managerActor),AccessDeniedError) // not their person
    await assert.rejects(readEmployeeTiming(db,managerActor,manager),AccessDeniedError)
    assert.equal((await readEmployeeTiming(db,managerActor,employee)).current,null)
    await assert.rejects(timing(jitesh,'11:00','17:00','2026-11-09',gbAdminActor),(e:unknown)=>e instanceof ScheduleError && e.status===404) // other company
    for (const [s,e] of [['11:00','11:30'],['17:00','11:00'],['25:00','26:00'],['9:00','17:00'],['11:00',null],[null,'17:00'],[1100,1700]]) {
      await assert.rejects(timing(jitesh,s,e,'2026-11-09'),(x:unknown)=>x instanceof ScheduleError && x.code==='invalid_timing')
    }
    await assert.rejects(timing(jitesh,'11:00','17:00','soon'),(e:unknown)=>e instanceof ScheduleError && e.code==='invalid_date')
    await timing(jitesh,'11:00','17:00','2026-11-09')
    const own=await scheduleDays(db,jitesh,'2026-11-06','2026-11-16')
    const ownDay=(d:string)=>own.find(x=>x.date===d)!
    assert.deepEqual([ownDay('2026-11-06').startTime,ownDay('2026-11-06').requiredMinutes,ownDay('2026-11-06').halfDayMinutes],['09:30',540,270]) // before it takes effect
    assert.deepEqual([ownDay('2026-11-09').startTime,ownDay('2026-11-09').requiredMinutes,ownDay('2026-11-09').halfDayMinutes],['11:00',360,180])
    assert.deepEqual([ownDay('2026-11-08').kind,ownDay('2026-11-15').kind,ownDay('2026-11-15').startTime],['HOLIDAY','WEEKLY_OFF','11:00']) // the shift still decides the day type
    assert.deepEqual([(await team('2026-11-06'))[jitesh]!.startTime,(await team('2026-11-09'))[jitesh]!.startTime,(await team('2026-11-09'))[jitesh]!.graceMinutes],['09:30','11:00',15])
    assert.equal((await team('2026-11-09'))[employee]!.startTime,'09:30') // nobody else is touched
    // Editing a date replaces it and audits what it replaced; another date can send the person back to the shift's timings.
    await timing(jitesh,'10:00','16:00','2026-11-09')
    assert.deepEqual((await scheduleDays(db,jitesh,'2026-11-09','2026-11-09'))[0]!.startTime,'10:00')
    await timing(jitesh,null,null,'2026-11-12')
    assert.deepEqual((await scheduleDays(db,jitesh,'2026-11-11','2026-11-12')).map(d=>[d.startTime,d.requiredMinutes]),[['10:00',360],['09:30',540]])
    assert.deepEqual((await db.query("SELECT detail->'previous' AS previous FROM schedule_audit WHERE action='timing.set' AND subject=$1 ORDER BY created_at,id",[jitesh])).rows.map(r=>r.previous),[null,{start_time:'11:00',end_time:'17:00'},null])
    const read1=await readEmployeeTiming(db,adminActor,jitesh)
    assert.deepEqual(read1.entries.map(e=>[e.effectiveFrom,e.startTime,e.endTime]),[['2026-11-12',null,null],['2026-11-09','10:00','16:00']])
    // "Current" is what applies today: a dated-ahead change does not show yet, and a person never given timings has none.
    await timing(kavita,'12:00','18:00','2026-01-05')
    await timing(kavita,null,null,'2099-01-01')
    assert.deepEqual((await readEmployeeTiming(db,adminActor,kavita)).current,{startTime:'12:00',endTime:'18:00',effectiveFrom:'2026-01-05'})
    assert.equal((await readEmployeeTiming(db,adminActor,employee)).current,null)
    assert.deepEqual((await readEmployeeTiming(db,adminActor,kavita)).shift,{name:'General Shift',startTime:'09:30'}) // the shift their own timings sit on
    // Leave integration: only dates the assigned shift treats as working can be applied for.
    const today=(await db.query<{d:string}>("SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS d")).rows[0]!.d
    const next=new Date(Date.parse(today+'T00:00:00Z')+86400000).toISOString().slice(0,10)
    if (next.slice(0,7)!==today.slice(0,7)) {t.diagnostic('No future date remains in the current month; leave integration skipped');return}
    const allOff=await saveShift(db,hrActor,{name:'Always off',startTime:'09:00',requiredMinutes:60,halfDayMinutes:30,weeklyOffDays:[1,2,3,4,5,6,7]})
    const always=await saveShift(db,hrActor,{name:'Always on',startTime:'09:00',requiredMinutes:60,halfDayMinutes:30,weeklyOffDays:[]})
    const worker=randomUUID()
    await db.query('INSERT INTO access_employees(id,display_name) VALUES ($1,$2)',[worker,'Worker'])
    await db.query('INSERT INTO access_subject_links(auth_provider,auth_subject,employee_id) VALUES ($1,$2,$3)',['issuer',worker,worker])
    await assignShift(db,hrActor,{employeeId:worker,siteId:site,shiftId:allOff.id,effectiveFrom:'2026-01-01',reason:'Test'})
    const workerActor=await resolveAuthenticatedSubject(db,subject(worker))
    assert.equal(await isWorkingDay(db,worker,next),false)
    await assert.rejects(applyForPaidLeave(db,workerActor,{workDate:next,note:'Schedule integration test'}),(e:unknown)=>e instanceof LeaveError && e.code==='not_scheduled_work_date')
    await assignShift(db,hrActor,{employeeId:worker,siteId:site,shiftId:always.id,effectiveFrom:'2026-01-02',reason:'Test'})
    assert.equal(await isWorkingDay(db,worker,next),true)
    await applyForPaidLeave(db,workerActor,{workDate:next,note:'Schedule integration test'})
    assert.equal((await db.query('SELECT 1 FROM leave_work_dates WHERE employee_id=$1 AND work_date=$2',[worker,next])).rows.length,1)
  } finally {
    await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(()=>{})
    await db.end()
  }
})
