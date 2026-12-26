// PURPOSE: Pick the automatic punch for a recognised face from the IST wall clock (check-in only; check-out is always tapped).
package com.elt.attendance.kiosk

import java.time.LocalTime
import java.time.ZoneId

internal object PunchWindow {
    // ponytail: one company-wide rule; read the employee's shift from the schedule feature when sites differ.
    val IN_FROM: LocalTime = LocalTime.of(5, 0) // Someone leaving after midnight is not checked in for the new day.
    val IN_BEFORE: LocalTime = LocalTime.NOON
    val ZONE: ZoneId = ZoneId.of("Asia/Kolkata")

    /** IN from 5 AM until noon; otherwise the employee taps Check in or Check out. Check-out never starts on its own. */
    fun action(now: LocalTime = LocalTime.now(ZONE)): Action? = if (now >= IN_FROM && now < IN_BEFORE) Action.IN else null
}
