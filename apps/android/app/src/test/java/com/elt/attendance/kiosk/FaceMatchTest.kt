// PURPOSE: Check the shared face-match rule, the per-frame skip/accept/stop decision and the capture restart window.
package com.elt.attendance.kiosk

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.sqrt

class FaceMatchTest {
    private fun axis(index: Int) = FloatArray(128) { if (it == index) 1f else 0f }

    /** Unit vector whose similarity to axis(0) is [cosine] and to every other axis(i) is 0 except axis([other]). */
    private fun at(cosine: Double, other: Int = 1) = FloatArray(128) {
        when (it) {
            0 -> cosine.toFloat()
            other -> sqrt(1 - cosine * cosine).toFloat()
            else -> 0f
        }
    }

    private val alice = Template("e1", "t1", axis(0), "Alice")
    private val bob = Template("e2", "t2", axis(1), "Bob")

    @Test
    fun clearMatchReturnsTemplateScoreAndMargin() {
        val hit = checkNotNull(FaceMatch.best(at(.80, other = 5), listOf(alice, bob)))
        assertEquals(alice, hit.template)
        assertEquals(.80, hit.score, 1e-4)
        assertEquals(.80, hit.margin, 1e-4)
    }

    @Test
    fun belowMinimumIsRejected() {
        assertNull(FaceMatch.best(at(.45, other = 5), listOf(alice, bob)))
    }

    @Test
    fun smallMarginOverRunnerUpIsRejected() {
        // .60 vs .55: both above MIN, margin .05 < MARGIN.
        val probe = FloatArray(128).also { it[0] = .60f; it[1] = .55f; it[2] = sqrt(1 - .36f - .3025f) }
        assertNull(FaceMatch.best(probe, listOf(alice, bob)))
    }

    @Test
    fun emptyRosterIsRejected() {
        assertNull(FaceMatch.best(axis(0), emptyList()))
    }

    @Test
    fun goodFrameIsAcceptedWithScaledScore() {
        val verdict = judgeFrame(at(.80, other = 5), null, null, listOf(alice, bob)) as FrameVerdict.Accept
        assertEquals(alice, verdict.template)
        assertEquals(8000, verdict.score)
        assertEquals(8000, verdict.margin)
    }

    @Test
    fun unmatchedFrameIsSkippedNotFatal() {
        assertTrue(judgeFrame(at(.30, other = 5), null, null, listOf(alice, bob)) is FrameVerdict.Skip)
        assertTrue(judgeFrame(axis(9), axis(9), alice, listOf(alice, bob)) is FrameVerdict.Skip)
    }

    @Test
    fun differentPersonStopsTheCapture() {
        assertTrue(judgeFrame(at(.80, other = 5), axis(7), null, listOf(alice, bob)) is FrameVerdict.Stop)
    }

    @Test
    fun candidateChangeMidSequenceStopsTheCapture() {
        // Matches Bob clearly, but the sequence locked onto Alice; same-person check passes against a Bob-like first sample.
        val first = axis(1)
        assertTrue(judgeFrame(axis(1), first, alice, listOf(alice, bob)) is FrameVerdict.Stop)
    }

    @Test
    fun emptyRosterStopsAPunchAndEnrollmentAcceptsAnyFace() {
        assertTrue(judgeFrame(axis(0), null, null, emptyList()) is FrameVerdict.Stop)
        assertEquals(FrameVerdict.Accept(null, 0, 0), judgeFrame(axis(0), null, null, null))
    }

    @Test
    fun windowStaysOpenWhileASequenceCanStillFinish() {
        assertEquals(Window.OPEN, captureWindow(total = 3000, rel = 3000, count = 0, firstRel = 0, lastRel = 0))
        assertEquals(Window.OPEN, captureWindow(total = 2000, rel = 2000, count = 2, firstRel = 500, lastRel = 900))
    }

    @Test
    fun windowRestartsWhenNoFrameIsAcceptedByThreeAndAHalfSeconds() {
        assertEquals(Window.RESTART, captureWindow(total = 3600, rel = 3600, count = 0, firstRel = 0, lastRel = 0))
    }

    @Test
    fun windowRestartsWhenThePartialSequenceCannotFinishWithinEightAndAHalfSeconds() {
        // One frame at 3 s; at 8.3 s the next two frames would need 8.55 s.
        assertEquals(Window.RESTART, captureWindow(total = 8300, rel = 8300, count = 1, firstRel = 3000, lastRel = 3000))
        assertEquals(Window.OPEN, captureWindow(total = 8000, rel = 8000, count = 1, firstRel = 3000, lastRel = 3000))
    }

    @Test
    fun windowExpiresAtTheTwelveSecondCap() {
        assertEquals(Window.OPEN, captureWindow(total = 12_000, rel = 100, count = 0, firstRel = 0, lastRel = 0))
        assertEquals(Window.EXPIRED, captureWindow(total = 12_001, rel = 100, count = 0, firstRel = 0, lastRel = 0))
    }
}
