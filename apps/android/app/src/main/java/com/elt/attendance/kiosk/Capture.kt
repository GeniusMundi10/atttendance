// PURPOSE: Require a fresh, consistent single-face sequence (skipping bad frames) before creating enrollment or punch evidence; owns the face-match thresholds.
package com.elt.attendance.kiosk

import android.os.SystemClock
import androidx.camera.core.ImageProxy
import org.json.JSONArray
import java.util.concurrent.Future
import kotlin.math.roundToInt

internal sealed interface CapturePurpose {
    /** [challenge] is fetched in parallel with the camera starting; wait for it only when the punch is signed. */
    data class Punch(
        val action: Action,
        val challenge: Future<Challenge>,
        val roster: List<Template>,
        val timing: PunchTiming = PunchTiming(),
    ) : CapturePurpose
    data class Enrollment(val employeeId: String, val code: String) : CapturePurpose
    /** [poses] are the guided-angle embeddings collected before the live check; they are blended into the template. */
    data class SelfServiceEnrollment(val claim: EnrollmentClaim, val poses: List<FloatArray> = emptyList()) : CapturePurpose
    data object Diagnostic : CapturePurpose
}
internal data class CaptureResult(val frames: JSONArray, val template: Template?, val embedding: JSONArray?)

/** Stage durations in ms for one punch, logged as numbers only (tag EltKioskTiming). */
internal class PunchTiming {
    @Volatile var rosterMs = 0L
    @Volatile var challengeMs = 0L
    @Volatile var captureStart = 0L
    @Volatile var captureMs = 0L
    @Volatile var skipped = 0
}

/** Live samples one capture needs; the kiosk shows punch progress as a share of this. */
internal const val PUNCH_SAMPLES = 3

/** Single source of the face acceptance rule; the server uses the same numbers (FACE_MATCH_MIN / FACE_MATCH_MARGIN). */
internal object FaceMatch {
    const val MIN = .50
    const val MARGIN = .10
    /** Registration "already registered" line; same knob as the server's DUPLICATE_FACE_SIMILARITY. */
    const val DUPLICATE = .65

    data class Hit(val template: Template, val score: Double, val margin: Double)

    /** The one enrolled face that clearly matches [embedding], or null (empty roster, below MIN, or too close to the runner-up). */
    fun best(embedding: FloatArray, roster: List<Template>): Hit? {
        val ranked = roster.map { it to similarity(embedding, it.feature) }.sortedByDescending { it.second }
        val (candidate, best) = ranked.firstOrNull() ?: return null
        val margin = best - (ranked.getOrNull(1)?.second ?: 0.0)
        return if (best >= MIN && margin >= MARGIN) Hit(candidate, best, margin) else null
    }
}

/** What to do with one frame whose face already passed detection, bounds and liveness. */
internal sealed interface FrameVerdict {
    data class Accept(val template: Template?, val score: Int, val margin: Int) : FrameVerdict
    /** Drop this frame and keep scanning. */
    data class Skip(val reason: String) : FrameVerdict
    /** End the capture. */
    data class Stop(val reason: String) : FrameVerdict
}

internal const val SAME_PERSON_MIN = .60
internal const val NO_MATCH_MESSAGE = "No single enrolled face matched. Try again or contact your supervisor."

/** [first] is the first accepted sample of this sequence; [locked] the template it matched. [roster] is null unless punching. */
internal fun judgeFrame(embedding: FloatArray, first: FloatArray?, locked: Template?, roster: List<Template>?): FrameVerdict {
    if (first != null && similarity(first, embedding) < SAME_PERSON_MIN) {
        return FrameVerdict.Stop("Keep the same person in view for the whole check.")
    }
    if (roster == null) return FrameVerdict.Accept(null, 0, 0)
    if (roster.isEmpty()) return FrameVerdict.Stop("No active faces are enrolled for this site.")
    val hit = FaceMatch.best(embedding, roster) ?: return FrameVerdict.Skip(NO_MATCH_MESSAGE)
    if (locked != null && locked != hit.template) return FrameVerdict.Stop(NO_MATCH_MESSAGE)
    return FrameVerdict.Accept(hit.template, (hit.score * 10000).roundToInt(), (hit.margin * 10000).roundToInt().coerceIn(0, 10000))
}

internal enum class Window { OPEN, RESTART, EXPIRED }

/** Total time a capture may run; each window inside it must satisfy the server's sequence rules (first <= 3.5 s, third <= 8.5 s). */
internal const val CAPTURE_CAP_MS = 12_000L

/**
 * [total] ms since capture start, [rel] ms since this window started, [count] frames accepted in it, with the first/last
 * at [firstRel]/[lastRel]. RESTART when the window can no longer produce a sequence the server will accept.
 */
internal fun captureWindow(total: Long, rel: Long, count: Int, firstRel: Long, lastRel: Long): Window {
    if (total > CAPTURE_CAP_MS) return Window.EXPIRED
    if (count == 0) return if (rel > 3500) Window.RESTART else Window.OPEN
    // Earliest this frame could be accepted, then the remaining frames follow at 250 ms gaps; first to third needs 650 ms.
    val next = maxOf(rel, lastRel + 250)
    val third = maxOf(next + 250L * (PUNCH_SAMPLES - 1 - count), firstRel + 650)
    return if (third > 8500) Window.RESTART else Window.OPEN
}

/** Consecutive skipped frames before the reason is shown live, so one bad frame does not flicker a warning. */
internal const val HINT_AFTER_SKIPS = 3

/** [onHint] gets the skip reason once frames keep failing, so the employee learns why within about a second, not at the cap. */
internal class FaceCapture(
    val purpose: CapturePurpose,
    private val onHint: (String) -> Unit = {},
    private val onSampleAccepted: (Int) -> Unit = {},
) {
    private val started = SystemClock.elapsedRealtimeNanos()
    private val frames = mutableListOf<JSONArray>()
    private val samples = mutableListOf<FloatArray>()
    private var template: Template? = null
    private var windowStart = 0L
    private var first = 0L
    private var previous = 0L
    private var lastSkip = "Face capture timed out. Try again."

    /** Frames dropped as unusable; read after the capture for the timing log. */
    var skipped = 0
        private set

    private var streak = 0

    private fun skip(reason: String): CaptureResult? {
        skipped += 1
        streak += 1
        if (streak >= HINT_AFTER_SKIPS && (streak == HINT_AFTER_SKIPS || reason != lastSkip)) onHint(reason)
        lastSkip = reason
        return null
    }

    fun accept(image: ImageProxy, engine: FaceEngine): CaptureResult? {
        // A kiosk is enabled only on a front camera with the same clock source as elapsedRealtimeNanos.
        if (image.imageInfo.timestamp <= started) return null
        val total = (image.imageInfo.timestamp - started) / 1_000_000
        var rel = total - windowStart
        when (captureWindow(total, rel, frames.size, first, previous)) {
            Window.EXPIRED -> throw CaptureRejected(lastSkip)
            Window.RESTART -> {
                // Start a fresh window so the server still sees a sequence inside its timing rules.
                windowStart = total
                rel = 0
                frames.clear(); samples.clear(); template = null
                onSampleAccepted(0)
            }
            Window.OPEN -> Unit
        }
        if (frames.isNotEmpty() && rel - previous < 250) return null
        if (frames.size == 2 && rel - first < 650) return null

        val sample = try { engine.inspect(image) } catch (skipFrame: FrameSkipped) { return skip(skipFrame.reason) }
        val roster = (purpose as? CapturePurpose.Punch)?.roster
        var score = 0
        var margin = 0
        when (val verdict = judgeFrame(sample.embedding, samples.firstOrNull(), template, roster)) {
            is FrameVerdict.Stop -> throw CaptureRejected(verdict.reason)
            is FrameVerdict.Skip -> return skip(verdict.reason)
            is FrameVerdict.Accept -> { template = verdict.template; score = verdict.score; margin = verdict.margin }
        }

        if (frames.isEmpty()) first = rel
        previous = rel
        frames += JSONArray(listOf(rel.toInt(), sample.liveness, score, margin))
        samples += sample.embedding
        streak = 0
        onSampleAccepted(frames.size)
        if (frames.size < PUNCH_SAMPLES) return null
        val poses = (purpose as? CapturePurpose.SelfServiceEnrollment)?.poses.orEmpty()
        // The angle sweep is unverified for liveness, so it must be the same person as the live frames.
        if (poses.any { similarity(it, samples.first()) < PoseSweep.SAME_PERSON }) {
            throw CaptureRejected("Keep the same person in view for the whole check.")
        }
        // Enrollment stores this blend; a punch sends it as v2 evidence so the server can re-verify the face.
        val embedding = if (purpose !is CapturePurpose.Diagnostic) {
            val blended = samples + poses
            val average = normalized(FloatArray(128) { coordinate -> blended.sumOf { it[coordinate].toDouble() }.toFloat() })
            JSONArray(average.map { (it * 10000).roundToInt() })
        } else null
        return CaptureResult(JSONArray(frames), template, embedding)
    }
}

/**
 * Guided enrollment angles: straight, one side, the other side, chin one way, then the other. Each step needs the face
 * in the oval at that angle for two consecutive frames. Angles are measured against the employee's own straight pose.
 */
/** Thrown when the straight-ahead face already belongs to a registered employee; [firstName] is theirs. */
internal class AlreadyRegistered(val firstName: String) : IllegalStateException("Face already registered")

/**
 * [roster] is this kiosk's registered faces. The enrolling employee has none yet, so any match is someone else;
 * it is checked on the first step so they are stopped early. The server repeats this check on completion.
 */
internal class PoseSweep(val claim: EnrollmentClaim, val flow: Int, private val roster: List<Template> = emptyList()) {
    companion object {
        val prompts = listOf(
            "Look straight",
            "Turn your head left",
            "Now turn right",
            "Tilt your chin up a little",
            "Now lower your chin a little",
        )
        // ponytail: calibration knobs on YuNet landmarks; retune per camera if steps feel too easy or too hard.
        const val TURN = .22f
        const val TILT = .08f
        // The second tilt reverses the first, and a lowered chin shows less on camera, so it needs less travel.
        const val RETURN_TILT = .05f
        const val FACING = .12f
        const val SAME_PERSON = .40
    }

    val embeddings = mutableListOf<FloatArray>()
    var step = 0
        private set
    val done get() = step >= prompts.size
    private var held = 0
    private var baseYaw = 0f
    private var basePitch = 0f
    private var turnSign = 0f
    private var tiltSign = 0f

    /** Tilt steps tolerate the face drifting off-centre or shrinking, since a lowered chin moves it up in the frame. */
    val tilting get() = step >= 3

    /** Returns true when this frame completed a step. */
    fun accept(tracked: Tracked, inOval: Boolean): Boolean {
        val face = tracked.face
        val embedding = tracked.embedding
        if (done || face == null || embedding == null || !inOval) { held = 0; return false }
        val turn = yaw(face) - baseYaw
        val tilt = pitch(face) - basePitch
        val posed = when (step) {
            0 -> kotlin.math.abs(yaw(face)) < FACING
            1 -> kotlin.math.abs(turn) > TURN
            2 -> turn * turnSign < -TURN
            3 -> kotlin.math.abs(tilt) > TILT
            else -> tilt * tiltSign < -RETURN_TILT
        }
        if (!posed) { held = 0; return false }
        if (++held < 2) return false
        // A tilted face (a lowered chin most of all) often reads too poorly to match. Waiting for a clearer frame could
        // stall forever, so the tilt step still counts but its embedding is left out of the template. The sweep is not
        // a liveness proof, and the final live check still requires the same person.
        val clear = embeddings.isEmpty() || similarity(embeddings.first(), embedding) >= SAME_PERSON
        if (!clear && !tilting) throw CaptureRejected("Keep the same person in view for the whole check.")
        if (step == 0) {
            val match = roster.maxByOrNull { similarity(embedding, it.feature) }
            if (match != null && similarity(embedding, match.feature) >= FaceMatch.DUPLICATE) {
                throw AlreadyRegistered(match.displayName.substringBefore(' ').ifBlank { "there" })
            }
        }
        when (step) {
            0 -> { baseYaw = yaw(face); basePitch = pitch(face) }
            1 -> turnSign = kotlin.math.sign(turn)
            3 -> tiltSign = kotlin.math.sign(tilt)
        }
        if (clear) embeddings += embedding
        held = 0
        step += 1
        return true
    }
}
