// PURPOSE: Commit kiosk verification, employee eligibility and the punch in one transaction.
import type { PoolClient } from 'pg'
import { verifyDeviceOrigin, verifyEvidence } from '../features/biometrics/server.ts'
import { punch } from '../features/biometrics/protocol.ts'
import { checkKioskEligibility } from '../features/access/access.ts'
import { digestPunchEvidence, findCommittedPunchRetry, recordPunch } from '../features/attendance/attendance.ts'
import type { PunchReceipt } from '../features/attendance/attendance.ts'
import { listEffectiveDaysByEmployee } from '../features/corrections/corrections.ts'

/** Adds the day's first check-in, from the same source as the portal and reports, so the kiosk can show hours worked. */
async function withFirstIn(client: PoolClient, receipt: PunchReceipt) {
  const date = new Date(Date.parse(receipt.recordedAt) + 330 * 60_000).toISOString().slice(0, 10)
  const days = (await listEffectiveDaysByEmployee(client, [receipt.employeeId], {from:date, to:date})).get(receipt.employeeId)
  return {...receipt, firstInAt:days?.[0]?.in?.recordedAt ?? null}
}

/** `anyOrder` comes from the kiosk build: older kiosks keep the IN-then-OUT rules and the exact receipt they had. */
export async function submitPunch(client: PoolClient, input: unknown, anyOrder = false) {
  const request = punch(input)
  await verifyDeviceOrigin(client,request)
  const origin = {deviceId:request.deviceId, action:request.action, requestId:request.requestId,
    challengeId:request.challengeId, proofDigest:digestPunchEvidence(request.evidence)}
  const existing = await findCommittedPunchRetry(client,origin)
  if (existing) return anyOrder ? withFirstIn(client,existing) : existing
  const verified = await verifyEvidence(client,request)
  await checkKioskEligibility(client,verified)
  const receipt = await recordPunch(client,{...origin,employeeId:verified.employeeId,siteId:verified.siteId},{anyOrder})
  return anyOrder ? withFirstIn(client,receipt) : receipt
}
