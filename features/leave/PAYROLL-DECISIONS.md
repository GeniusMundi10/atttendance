<!-- PURPOSE: Record how ELT settled the pay-affecting questions in the Attendance & Leave Policy and HR Flow workbook. -->
# Payroll decisions (settled 7 Dec 2026; late and short leave revised 30 Dec 2026)

`features/reports` applies these; change them there and here together.

1. **Late and short-hours deductions:** separate counters. Each allows three occasions a month; each later occasion is
   0.25 day absent. Example: 4 late and 4 short-hours days = 0.25 + 0.25 = 0.5 day. Approved corrections count as the
   corrected times. Late means check-in after 9:30 plus the shift's 10-minute grace (so from 9:41). The grace stays, and
   is never shown to employees (30 Dec 2026). A late day is a late day: nothing the person does afterwards covers it.
   A day with a half counted absent is not also late (changed 27 Dec 2026).
2. **Full and half day:** 9 h full, 4.5 h half. A day with 4.5–9 h is present and counts as a short-hours day; under
   4.5 h is a half day (0.5 absent). A day with only one punch is absent until a correction is approved.
3. **Short leave:** 8 hours a month, up to 2 hours at a time, to the minute, one a day (changed 26 Dec 2026 from half-hour steps up to 3 hours; older ones stay as they are); resets monthly, no carry
   forward. It always adds to worked time. It never covers a late arrival after the fact (30 Dec 2026): it moves the late
   threshold only when it starts at or before the shift start (or is an older request with no start time) **and** was
   applied before that day's check-in; a mid-day or evening short leave never does. Once someone has checked in, their own
   short leave for that day cannot start before the check-in time (`short_before_check_in`). Only whoever may act for the
   person (an Admin, or their reporting manager) can excuse a late after the fact, by applying the short leave for them
   with a reason: that request is not refused, and it moves the threshold like one applied beforehand. The report is
   worked out live, so this also re-counts earlier months. No pay deduction of its own.
4. **Optional holiday:** one a calendar year, on a restricted holiday, available after three months of service
   (`access_employees.joined_on`; when HR has not set it, the wait is not applied).
5. **Leave without pay:** only after the month's paid leave is used or reserved. One full LWP day is 1 absent day.
   A day with one paid half and one unpaid half is 0.5 absent.
6. **Holiday and weekly-off pay:** paid. Payable days = calendar days − total absent days.

Still open: partial-month paid-leave credit for joiners and leavers (everyone gets the full day today), and extra pay or
compensatory off for working on a Sunday or holiday (shown on the report as worked, not paid extra).
