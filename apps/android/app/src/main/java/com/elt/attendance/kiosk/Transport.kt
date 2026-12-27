// PURPOSE: Sign kiosk requests and accept committed receipts over HTTPS.
package com.elt.attendance.kiosk

import android.content.Context
import android.content.RestrictionsManager
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.URI
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.Signature
import java.time.Instant
import java.time.format.DateTimeFormatterBuilder
import java.util.UUID
import java.net.HttpURLConnection

internal val uuidPattern = Regex("[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
internal val secretPattern = Regex("[A-Za-z0-9_-]{43}")
private val formatter = DateTimeFormatterBuilder().appendInstant(3).toFormatter()
internal fun urlBase64(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
/** The kiosk keeps its roster this long between refreshes. */
internal const val ROSTER_TTL_MS = 5 * 60_000L

internal fun canonical(vararg values: Any) = JSONArray(values.toList()).toString()

internal enum class Mode { KIOSK, PROVISION, ENROLL }
internal enum class Action { IN, OUT }

internal data class KioskConfig(val origin: String, val deviceId: String, val cloudProject: Long, val mode: Mode, val employeeId: String?) {
    companion object {
        fun read(context: Context): KioskConfig? {
            val values = context.getSystemService(RestrictionsManager::class.java).applicationRestrictions
            val hasManagedConnection = listOf("deviceId", "baseUrl").any(values::containsKey)
            if (!hasManagedConnection) return LocalDeviceSetup.read(context)

            val origin = SetupPolicy.origin(values.getString("baseUrl") ?: "")
            val deviceId = values.getString("deviceId") ?: ""
            require(uuidPattern.matches(deviceId))
            val cloudProject = SetupPolicy.cloudProject(values.getString("cloudProject", "1"))
            val mode = when (values.getString("mode", "kiosk")) {
                "kiosk" -> Mode.KIOSK
                "provision" -> Mode.PROVISION
                "enroll" -> Mode.ENROLL
                else -> error("Unsupported kiosk mode")
            }
            val employeeId = values.getString("employeeId")
            if (mode == Mode.ENROLL) SetupPolicy.employeeId(employeeId ?: "")
            return KioskConfig(origin, deviceId, cloudProject, mode, employeeId)
        }
    }
}

internal class DeviceSigner(deviceId: String, create: Boolean) {
    private val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private val pair: KeyStore.PrivateKeyEntry

    init {
        val alias = "elt-kiosk-signing-$deviceId"
        if (!store.containsAlias(alias) && create) {
            val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
            generator.initialize(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(java.security.spec.ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256).build())
            generator.generateKeyPair()
        }
        pair = store.getEntry(alias, null) as? KeyStore.PrivateKeyEntry ?: error("Kiosk is not provisioned")
        val factory = KeyFactory.getInstance(pair.privateKey.algorithm, "AndroidKeyStore")
        val info = factory.getKeySpec(pair.privateKey, KeyInfo::class.java)
        require(info.securityLevel in listOf(KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT, KeyProperties.SECURITY_LEVEL_STRONGBOX))
    }

    fun publicKey(): String = urlBase64(pair.certificate.publicKey.encoded)

    fun sign(payload: String): String = urlBase64(Signature.getInstance("SHA256withECDSA").run {
        initSign(pair.privateKey)
        update(payload.toByteArray(Charsets.UTF_8))
        sign()
    })
}

// PURPOSE: Keep the signed kiosk request format compatible when Play verification is disabled.
internal class PlayProof {
    fun prepare() = Unit
    fun token(): String = "unverified-kiosk-app-" + "0".repeat(64)
}

internal data class Challenge(val challengeId: String, val nonce: String, val expiresAt: Instant)
internal data class Template(val employeeId: String, val templateId: String, val feature: FloatArray, val displayName: String)
/** [firstInAt] is the day's first check-in: explicit null when there is none, Missing from a server older than kiosk 0.2.0. */
internal data class Receipt(
    val action: Action,
    val recordedAt: Instant,
    val firstInAt: LastRecordedAt = LastRecordedAt.Missing,
)
internal data class EnrollmentNotice(val version: String, val text: String)
internal data class EnrollmentClaim(
    val claimRequestId: String,
    val sessionId: String,
    val employeeFirstName: String,
    val siteName: String,
    val registrationRevision: Int,
    val notice: EnrollmentNotice,
    val captureExpiresAt: Instant,
)
internal data class EnrollmentStatus(
    val state: String,
    val sessionId: String?,
    val employeeFirstName: String?,
    val siteName: String?,
    val completedAt: Instant?,
)
internal class ApiRejected(
    val code: String,
    val waitSeconds: Int? = null,
    val registeredName: String? = null,
    val lastRecordedAt: LastRecordedAt = LastRecordedAt.Missing,
    val expectedAction: Action? = null,
) : IOException("Kiosk request rejected") {
    // Kept for existing display code; typed consumers should distinguish missing from explicit null.
    val lastPunchAt: Instant? get() = (lastRecordedAt as? LastRecordedAt.Timestamp)?.instant
}

internal class ApiUnavailable(val code: String) : IOException("Attendance service unavailable")

internal class KioskApi(private val config: KioskConfig, private val signer: DeviceSigner, private val play: PlayProof) {
    private var cachedRoster: List<Template> = emptyList()
    private var rosterUntil = 0L

    fun roster(force: Boolean = false): List<Template> {
        // This class is called on the serialized network executor. The server rechecks site and template on every punch.
        if (!force && android.os.SystemClock.elapsedRealtime() < rosterUntil && cachedRoster.isNotEmpty()) return cachedRoster
        val result = post("roster", JSONObject().put("deviceId", config.deviceId), proof("elt-roster-v1"))
        val templates = result.getJSONArray("templates")
        val roster = List(templates.length()) { index ->
            val item = templates.getJSONObject(index)
            val employee = item.getString("employeeId").also { require(uuidPattern.matches(it)) }
            val template = item.getString("templateId").also { require(uuidPattern.matches(it)) }
            val embedding = item.getJSONArray("embedding")
            require(embedding.length() == 128)
            val feature = FloatArray(128) { embedding.getInt(it).also { value -> require(value in -10000..10000) } / 10000f }
            require(kotlin.math.abs(feature.sumOf { it.toDouble() * it } - 1.0) < .003)
            Template(employee, template, feature, item.optString("displayName").take(100))
        }
        cachedRoster = roster
        rosterUntil = android.os.SystemClock.elapsedRealtime() + ROSTER_TTL_MS
        return roster
    }

    fun challenge(action: Action): Challenge {
        val result = post("challenges", JSONObject().put("deviceId", config.deviceId).put("action", action.name),
            proof("elt-challenge-v1", action.name))
        return Challenge(result.getString("challengeId").also { require(uuidPattern.matches(it)) },
            result.getString("nonce").also { require(secretPattern.matches(it)) }, Instant.parse(result.getString("expiresAt")))
    }

    fun preparePunch(action: Action, challenge: Challenge, template: Template, frames: JSONArray, embedding: JSONArray): String {
        require(Instant.now().isBefore(challenge.expiresAt))
        val requestId = UUID.randomUUID().toString()
        val payload = canonical("elt-punch-v2", config.deviceId, action.name, requestId, challenge.challengeId,
            2, template.employeeId, template.templateId, challenge.nonce, frames, embedding)
        val token = play.token()
        val evidence = JSONObject().put("version", 2).put("employeeId", template.employeeId).put("templateId", template.templateId)
            .put("nonce", challenge.nonce).put("frames", frames).put("embedding", embedding).put("integrityToken", token)
            .put("signature", signer.sign(canonical(payload, token)))
        return JSONObject().put("deviceId", config.deviceId).put("action", action.name).put("requestId", requestId)
            .put("challengeId", challenge.challengeId).put("evidence", evidence).toString()
    }

    fun submitPunch(pending: PendingPunch): Receipt {
        require(pending.origin == config.origin && pending.deviceId == config.deviceId)
        val receipt = post("punches", pending.body)
        val submitted = JSONObject(pending.body)
        val action = Action.valueOf(receipt.getString("action"))
        require(action.name == submitted.getString("action") &&
            receipt.getString("employeeId") == submitted.getJSONObject("evidence").getString("employeeId") &&
            uuidPattern.matches(receipt.getString("punchId")))
        return Receipt(action, Instant.parse(receipt.getString("recordedAt")), PunchVoice.decodeLastRecordedAt(
            receipt.has("firstInAt"), receipt.opt("firstInAt").takeUnless { it === JSONObject.NULL }))
    }

    fun enroll(employeeId: String, setupCode: String, embedding: JSONArray, frames: JSONArray) {
        val issuedAt = formatter.format(Instant.now())
        val requestId = UUID.randomUUID().toString()
        val payload = canonical("elt-enroll-v1", config.deviceId, employeeId, requestId, issuedAt, setupCode, embedding, frames)
        val token = play.token()
        val body = JSONObject().put("deviceId", config.deviceId).put("employeeId", employeeId)
            .put("setupCode", setupCode).put("embedding", embedding).put("frames", frames)
            .put("requestId", requestId).put("issuedAt", issuedAt).put("integrityToken", token)
            .put("signature", signer.sign(canonical(payload, token)))
        val result = post("enrollments", body)
        require(result.getString("employeeId") == employeeId && uuidPattern.matches(result.getString("templateId")))
    }

    fun claimEnrollment(claimRequestId: String, code: String): EnrollmentClaim {
        require(uuidPattern.matches(claimRequestId) && EnrollmentPolicy.validCode(code))
        val body = JSONObject().put("deviceId", config.deviceId).put("requestId", claimRequestId).put("code", code)
        val result = post("enrollment-claim", body,
            proof("elt-enrollment-claim-v1", claimRequestId, code))
        require(result.getString("state") == "claimed")
        val responseClaimId = result.getString("claimRequestId")
        val sessionId = result.getString("sessionId")
        require(responseClaimId == claimRequestId && uuidPattern.matches(sessionId))
        val noticeJson = result.getJSONObject("notice")
        val notice = EnrollmentNotice(noticeJson.getString("version"), noticeJson.getString("text"))
        require(notice.version.isNotBlank() && notice.version.length <= 100 && notice.text.isNotBlank() && notice.text.length <= 12000)
        val firstName = result.getString("employeeFirstName").take(100)
        val siteName = result.getString("siteName").take(160)
        require(firstName.isNotBlank() && siteName.isNotBlank())
        return EnrollmentClaim(claimRequestId, sessionId, firstName, siteName,
            result.getInt("registrationRevision").also { require(it > 0) }, notice,
            Instant.parse(result.getString("captureExpiresAt")))
    }

    fun completeEnrollment(
        claim: EnrollmentClaim,
        consented: Boolean,
        embedding: JSONArray,
        frames: JSONArray,
    ) {
        require(consented && embedding.length() == 128 && frames.length() == 3)
        require(Instant.now().isBefore(claim.captureExpiresAt))
        val requestId = UUID.randomUUID().toString()
        val issuedAt = formatter.format(Instant.now())
        val payload = canonical("elt-enrollment-complete-v1", config.deviceId, claim.claimRequestId, claim.sessionId,
            requestId, issuedAt, claim.notice.version, true, embedding, frames)
        val integrityToken = play.token()
        val body = JSONObject().put("deviceId", config.deviceId)
            .put("claimRequestId", claim.claimRequestId).put("sessionId", claim.sessionId)
            .put("requestId", requestId).put("issuedAt", issuedAt)
            .put("consentVersion", claim.notice.version).put("consented", true)
            .put("embedding", embedding).put("frames", frames)
            .put("integrityToken", integrityToken)
            .put("signature", signer.sign(canonical(payload, integrityToken)))
        val result = post("enrollment-complete", body)
        require(result.getString("state") == "completed")
        result.optString("sessionId").takeIf { it.isNotEmpty() }?.let { require(it == claim.sessionId) }
    }

    fun enrollmentStatus(reference: EnrollmentReference): EnrollmentStatus {
        require(uuidPattern.matches(reference.claimRequestId))
        require(reference.sessionId == null || uuidPattern.matches(reference.sessionId))
        val body = JSONObject().put("deviceId", config.deviceId).put("claimRequestId", reference.claimRequestId)
        reference.sessionId?.let { body.put("sessionId", it) }
        val signed = proof("elt-enrollment-status-v1", reference.claimRequestId, reference.sessionId.orEmpty())
        val result = post("enrollment-status", body, signed)
        val state = result.getString("state")
        require(state in setOf("issued", "claimed", "completed", "expired", "cancelled", "superseded", "not_found"))
        val sessionId = result.optString("sessionId").takeIf { it.isNotEmpty() }
        require(sessionId == null || uuidPattern.matches(sessionId))
        return EnrollmentStatus(state, sessionId,
            result.optString("employeeFirstName").takeIf { it.isNotEmpty() }?.take(100),
            result.optString("siteName").takeIf { it.isNotEmpty() }?.take(160),
            result.optString("completedAt").takeIf { it.isNotEmpty() }?.let(Instant::parse))
    }

    fun cancelEnrollment(reference: EnrollmentReference) {
        require(uuidPattern.matches(reference.claimRequestId) && reference.sessionId != null && uuidPattern.matches(reference.sessionId))
        val body = JSONObject().put("deviceId", config.deviceId)
            .put("claimRequestId", reference.claimRequestId).put("sessionId", reference.sessionId)
        val signed = proof("elt-enrollment-cancel-v1", reference.claimRequestId, reference.sessionId)
        post("enrollment-cancel", body, signed)
    }

    private fun proof(kind: String, vararg arguments: String): String {
        val requestId = UUID.randomUUID().toString()
        val issuedAt = formatter.format(Instant.now())
        val signature = signer.sign(canonical(kind, config.deviceId, requestId, issuedAt, *arguments))
        return urlBase64(JSONObject().put("requestId", requestId).put("issuedAt", issuedAt)
            .put("signature", signature).toString().toByteArray(Charsets.UTF_8))
    }

    private fun post(endpoint: String, body: JSONObject, proof: String? = null) = post(endpoint, body.toString(), proof)

    private fun post(endpoint: String, body: String, proof: String? = null): JSONObject {
        val connection = URI(config.origin + "/api/kiosk/" + endpoint).toURL().openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "POST"
            connection.connectTimeout = 7000
            connection.readTimeout = 18000
            connection.instanceFollowRedirects = false
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json")
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("Cache-Control", "no-store")
            if (proof != null) connection.setRequestProperty("X-Kiosk-Proof", proof)
            // Asks the server to accept check-in and check-out in any order; kiosks before 0.2.0 do not send it.
            if (endpoint == "punches") connection.setRequestProperty("X-Kiosk-Punch-Order", "any")
            val bytes = body.toByteArray(Charsets.UTF_8)
            connection.setFixedLengthStreamingMode(bytes.size)
            connection.outputStream.use { it.write(bytes) }
            val status = connection.responseCode
            if (status in 400..499) {
                val error = connection.errorStream?.use { readBounded(it, 8192).toString(Charsets.UTF_8) }
                val errorObject = error?.let { runCatching { JSONObject(it) }.getOrNull() }
                val code = errorObject?.optString("error")?.takeIf { it.isNotEmpty() }
                // Only a definitive application-level rejection can retire an unresolved request.
                if (code != null && code.matches(Regex("[A-Za-z][A-Za-z0-9_]{2,80}"))) {
                    val wait = errorObject?.optInt("waitSeconds")?.takeIf { it > 0 }
                    val registered = errorObject?.optString("registeredName")?.takeIf { it.isNotBlank() }?.take(60)
                    val lastRecordedAt = errorObject?.let(PunchVoice::decodeLastRecordedAt) ?: LastRecordedAt.Missing
                    val expectedAction = errorObject?.let(PunchVoice::decodeExpectedAction)
                    throw ApiRejected(code, wait, registered, lastRecordedAt, expectedAction)
                }
                throw IOException("Kiosk server response was incomplete")
            }
            if (status !in 200..299) {
                val error = connection.errorStream?.use { readBounded(it, 8192).toString(Charsets.UTF_8) }
                val code = error?.let { runCatching { JSONObject(it).optString("error") }.getOrNull() }
                    ?.takeIf { it.matches(Regex("[A-Za-z][A-Za-z0-9_]{2,80}")) }
                throw ApiUnavailable(code ?: "http_$status")
            }
            val limit = if (endpoint == "roster") 4 * 1024 * 1024 else 32768
            val response = connection.inputStream.use { readBounded(it, limit) }
            return JSONObject(response.toString(Charsets.UTF_8))
        } catch (failure: IOException) {
            // Only a broken exchange drops its socket; fully read responses leave it pooled (keep-alive saves a TLS handshake per call).
            connection.disconnect()
            throw failure
        }
    }

    private fun readBounded(input: java.io.InputStream, limit: Int): ByteArray {
        val output = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(4096)
        while (true) {
            val count = input.read(buffer)
            if (count < 0) return output.toByteArray()
            if (output.size() + count > limit) throw IOException("Kiosk server response exceeded limit")
            output.write(buffer, 0, count)
        }
    }
}
