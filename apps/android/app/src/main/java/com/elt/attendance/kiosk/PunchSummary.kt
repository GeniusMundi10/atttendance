// PURPOSE: Words for the receipt pill, and who already checked in today so walking past does not check them in again.
package com.elt.attendance.kiosk

import android.content.Context
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

/** [big] is the hours worked, or the punch time when there are none to show. */
internal data class PunchSummary(val big: String, val detail: String) {
    companion object {
        private val clock = DateTimeFormatter.ofPattern("h:mm a", Locale.ENGLISH).withZone(PunchWindow.ZONE)

        fun of(receipt: Receipt): PunchSummary {
            val at = clock.format(receipt.recordedAt)
            if (receipt.action == Action.IN) return PunchSummary(at, "Checked in")
            val first = receipt.firstInAt
            return when {
                first is LastRecordedAt.Timestamp && first.instant.isBefore(receipt.recordedAt) ->
                    PunchSummary(hours(first.instant, receipt.recordedAt), "Checked out · ${clock.format(first.instant)} – $at")
                first == LastRecordedAt.ExplicitNull -> PunchSummary(at, "Checked out · No check-in today")
                // A server that does not send the first check-in yet.
                else -> PunchSummary(at, "Checked out")
            }
        }

        /** Whole minutes, rounded down like the portal. */
        private fun hours(from: Instant, to: Instant): String {
            val minutes = Duration.between(from, to).toMinutes()
            return "%dh %02dm".format(Locale.ENGLISH, minutes / 60, minutes % 60)
        }
    }
}

/** Employees who checked in on this kiosk today (IST). Survives a restart; only silences the automatic check-in. */
internal class CheckedInToday(context: Context) {
    private val store = context.getSharedPreferences("checked-in-today", Context.MODE_PRIVATE)
    private fun today() = LocalDate.now(PunchWindow.ZONE).toString()
    private fun ids(): Set<String> = if (store.getString("date", null) == today()) store.getStringSet("ids", null).orEmpty() else emptySet()

    operator fun contains(employeeId: String) = employeeId in ids()

    /** A receipt read late, for a punch made before midnight, is not a punch today. */
    fun add(employeeId: String, at: Instant) {
        if (at.atZone(PunchWindow.ZONE).toLocalDate().toString() != today()) return
        store.edit().putString("date", today()).putStringSet("ids", ids() + employeeId).apply()
    }
}
