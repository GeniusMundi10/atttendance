// PURPOSE: Parse and canonicalize the signed Android kiosk protocol.
import { createDecipheriv, createHash } from "node:crypto";

/** Minimum face similarity (dot/1e8 of unit vectors scaled to 10000) for a match, and the lead the best face needs over the runner-up. */
export const FACE_MATCH_MIN = 0.5;
export const FACE_MATCH_MARGIN = 0.1;

export class BiometricsError extends Error {
  code: string;
  status: number;
  /** Non-secret fields returned beside the error code, e.g. the registered first name on a duplicate face. */
  detail: Record<string, string>;

  constructor(code: string, status = 400, detail: Record<string, string> = {}) {
    super(code);
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

export type Action = "IN" | "OUT";
export type Frame = [elapsedMs: number, liveness: number, match: number, margin: number];
export type Punch = {
  deviceId: string;
  action: Action;
  requestId: string;
  challengeId: string;
  evidence: {
    version: number;
    employeeId: string;
    templateId: string;
    nonce: string;
    frames: Frame[];
    /** Present from evidence version 2: the live face the kiosk matched, re-checked by the server. */
    embedding?: number[];
    integrityToken: string;
    signature: string;
  };
};
export type RequestProof = { requestId: string; issuedAt: string; signature: string };
export type Enrollment = RequestProof & {
  deviceId: string;
  employeeId: string;
  setupCode: string;
  embedding: number[];
  frames: Frame[];
  integrityToken: string;
};

export function object(input: unknown, ...keys: string[]): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)
      || Object.keys(input).length !== keys.length || keys.some(key => !Object.hasOwn(input, key))) {
    throw new BiometricsError("INVALID_KIOSK_REQUEST");
  }
  return input as Record<string, unknown>;
}

export function uuid(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) {
    throw new BiometricsError("INVALID_KIOSK_REQUEST");
  }
  return value;
}

export function action(value: unknown): Action {
  if (value !== "IN" && value !== "OUT") throw new BiometricsError("INVALID_KIOSK_REQUEST");
  return value;
}

export function opaque(value: unknown, min: number, max: number): string {
  if (typeof value !== "string" || value.length < min || value.length > max
      || !/^[A-Za-z0-9_-]+$/.test(value)) throw new BiometricsError("INVALID_KIOSK_REQUEST");
  return value;
}

function token(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9._=-]{64,16384}$/.test(value)) {
    throw new BiometricsError("INVALID_KIOSK_REQUEST");
  }
  return value;
}

function instant(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
      || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new BiometricsError("INVALID_KIOSK_REQUEST");
  }
  return value;
}

function sequence(value: unknown): Frame[] {
  if (!Array.isArray(value) || value.length !== 3
      || value.some(frame => !Array.isArray(frame) || frame.length !== 4
        || frame.some(number => !Number.isInteger(number) || number < 0 || number > 10000))) {
    throw new BiometricsError("INVALID_KIOSK_REQUEST");
  }
  return value as Frame[];
}

/** A face embedding: 128 integers, each within 10000, whose length is 10000 (a unit vector scaled by 10000). */
export function faceVector(value: unknown): number[] {
  if (!Array.isArray(value) || value.length !== 128
      || value.some(n => !Number.isInteger(n) || Math.abs(n) > 10000)
      || Math.abs(Math.hypot(...value) - 10000) > 10) {
    throw new BiometricsError("INVALID_KIOSK_REQUEST");
  }
  return value;
}

export function templateKey(): Buffer {
  const key = process.env.KIOSK_TEMPLATE_KEY_HEX;
  if (!key || !/^[\da-f]{64}$/i.test(key)) throw new BiometricsError("KIOSK_TEMPLATES_UNAVAILABLE", 503);
  return Buffer.from(key, "hex");
}

/** The single decrypt for sealed face templates; [identity] is the `site/employee/template` AAD. */
export function openEmbedding(value: string, identity: string, key: Buffer = templateKey()): number[] {
  try {
    const bytes = Buffer.from(value, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(identity, "utf8"));
    decipher.setAuthTag(bytes.subarray(-16));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString("utf8"));
  } catch {
    throw new BiometricsError("KIOSK_TEMPLATES_UNAVAILABLE", 503);
  }
}

/** Cosine similarity of two unit vectors scaled by 10000. */
export function faceScore(a: number[], b: number[]): number {
  return a.reduce((sum, value, index) => sum + value * (b[index] ?? 0), 0) / 1e8;
}

export function proof(input: unknown): RequestProof {
  if (typeof input === "string") {
    try {
      input = JSON.parse(Buffer.from(opaque(input, 80, 512), "base64url").toString("utf8"));
    } catch {
      throw new BiometricsError("INVALID_DEVICE_PROOF", 401);
    }
  }
  const json = object(input, "requestId", "issuedAt", "signature");
  return { requestId: uuid(json.requestId), issuedAt: instant(json.issuedAt), signature: opaque(json.signature, 64, 108) };
}

export function punch(input: unknown): Punch {
  const json = object(input, "deviceId", "action", "requestId", "challengeId", "evidence");
  const version = (json.evidence as { version?: unknown } | null)?.version;
  if (version !== 1 && version !== 2) throw new BiometricsError("INVALID_KIOSK_REQUEST");
  const evidence = version === 2
    ? object(json.evidence, "version", "employeeId", "templateId", "nonce", "frames", "embedding", "integrityToken", "signature")
    : object(json.evidence, "version", "employeeId", "templateId", "nonce", "frames", "integrityToken", "signature");
  return {
    deviceId: uuid(json.deviceId), action: action(json.action), requestId: uuid(json.requestId),
    challengeId: uuid(json.challengeId),
    evidence: {
      version, ...(version === 2 ? { embedding: faceVector(evidence.embedding) } : {}),
      employeeId: uuid(evidence.employeeId), templateId: uuid(evidence.templateId),
      nonce: opaque(evidence.nonce, 43, 43), frames: sequence(evidence.frames),
      integrityToken: token(evidence.integrityToken), signature: opaque(evidence.signature, 64, 108),
    },
  };
}

export function enrollment(input: unknown): Enrollment {
  const json = object(input, "deviceId", "employeeId", "requestId", "issuedAt", "setupCode", "embedding", "frames", "integrityToken", "signature");
  // Integer coordinates are stable across Kotlin and JavaScript canonical JSON encoders.
  const embedding = faceVector(json.embedding);
  return {
    ...proof({ requestId: json.requestId, issuedAt: json.issuedAt, signature: json.signature }),
    deviceId: uuid(json.deviceId), employeeId: uuid(json.employeeId), setupCode: opaque(json.setupCode, 43, 43),
    frames: sequence(json.frames), embedding, integrityToken: token(json.integrityToken),
  };
}

export function checkSequence(frames: Frame[], match: boolean): void {
  if (frames[0][0] > 3500 || frames[2][0] > 8500 ||
      frames[1][0] - frames[0][0] < 250 || frames[2][0] - frames[1][0] < 250 ||
      frames[2][0] - frames[0][0] < 650 ||
      frames.some(frame => frame[1] < 9000 || (match && (frame[2] < 5000 || frame[3] < 1000)))) {
    throw new BiometricsError("BIOMETRIC_VERIFICATION_FAILED", 403);
  }
}

export function signedRequest(kind: string, deviceId: string, signed: RequestProof, extra: string[] = []): string {
  return JSON.stringify([kind, deviceId, signed.requestId, signed.issuedAt, ...extra]);
}

export function punchPayload(input: Punch): string {
  const { deviceId, action, requestId, challengeId, evidence } = input;
  if (evidence.version === 2) {
    return JSON.stringify(["elt-punch-v2", deviceId, action, requestId, challengeId, 2,
      evidence.employeeId, evidence.templateId, evidence.nonce, evidence.frames, evidence.embedding]);
  }
  return JSON.stringify(["elt-punch-v1", deviceId, action, requestId, challengeId,
    evidence.version, evidence.employeeId, evidence.templateId, evidence.nonce, evidence.frames]);
}

export function enrollmentPayload(input: Enrollment): string {
  return JSON.stringify(["elt-enroll-v1", input.deviceId, input.employeeId, input.requestId,
    input.issuedAt, input.setupCode, input.embedding, input.frames]);
}

export function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("base64url");
}

export function signedIntegrityPayload(payload: string, integrityToken: string): string {
  return JSON.stringify([payload, integrityToken]);
}
