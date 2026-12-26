// PURPOSE: Pin the hours and wording on the receipt pill, including a missing check-in and an older server.
package com.elt.attendance.kiosk

import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Test

class PunchSummaryTest {
    private val firstIn = LastRecordedAt.Timestamp(Instant.parse("2026-12-28T04:04:50Z"))
    private val out = Instant.parse("2026-12-28T12:46:55Z")

    private fun check(big: String, detail: String, receipt: Receipt) = assertEquals(PunchSummary(big, detail), PunchSummary.of(receipt))

    @Test
    fun checkOutShowsHoursFromTheFirstCheckIn() {
        check("8h 42m", "Checked out · 9:34 AM – 6:16 PM", Receipt(Action.OUT, out, firstIn))
        check("0h 05m", "Checked out · 9:34 AM – 9:40 AM", Receipt(Action.OUT, Instant.parse("2026-12-28T04:10:00Z"), firstIn))
    }

    @Test
    fun withoutHoursThePunchTimeIsShown() {
        check("6:16 PM", "Checked out · No check-in today", Receipt(Action.OUT, out, LastRecordedAt.ExplicitNull))
        check("6:16 PM", "Checked out", Receipt(Action.OUT, out))
        check("9:30 AM", "Checked out", Receipt(Action.OUT, Instant.parse("2026-12-28T04:00:00Z"), firstIn))
        check("9:34 AM", "Checked in", Receipt(Action.IN, firstIn.instant, firstIn))
    }
}
