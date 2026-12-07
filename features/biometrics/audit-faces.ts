// PURPOSE: Read-only report of registered faces that look too alike (pairs scoring at or above a floor), for HR to reset and re-register.
import { pathToFileURL } from "node:url";
import pg from "pg";
import { faceScore, openEmbedding, templateKey } from "./protocol.ts";

export type AuditFace = { employeeCode: string; name: string; embedding: number[] };
export type AuditPair = { a: AuditFace; b: AuditFace; score: number };

/** Every pair scoring at or above [floor], highest first. O(n^2); fine for one company. */
export function similarPairs(faces: AuditFace[], floor = 0.4): AuditPair[] {
  const pairs: AuditPair[] = [];
  faces.forEach((a, i) => faces.slice(i + 1).forEach(b => {
    if (a.employeeCode === b.employeeCode) return; // one person's own templates are not a mix-up
    const score = faceScore(a.embedding, b.embedding);
    if (score >= floor) pairs.push({ a, b, score });
  }));
  return pairs.sort((x, y) => y.score - x.score);
}

export const formatPair = ({ a, b, score }: AuditPair) =>
  `${a.employeeCode} ${a.name} ↔ ${b.employeeCode} ${b.name}  ${score.toFixed(2)}`;

async function main() {
  const floor = process.argv[2] === undefined ? 0.4 : Number(process.argv[2]);
  if (!process.env.DATABASE_URL || !process.env.KIOSK_TEMPLATE_KEY_HEX || !Number.isFinite(floor)) {
    console.error("Set DATABASE_URL and KIOSK_TEMPLATE_KEY_HEX (64 hex characters); optional argument: score floor, default 0.40.");
    process.exit(1);
  }
  const key = templateKey();
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
    const { rows } = await client.query(`
      SELECT template.template_id, template.site_id, template.employee_id, template.sealed_embedding,
             employee.employee_code, employee.display_name
      FROM kiosk_face_templates template
      JOIN access_employees employee ON employee.id = template.employee_id AND employee.active
      WHERE template.retired_at IS NULL
    `);
    const faces = rows.map(row => ({
      employeeCode: String(row.employee_code), name: String(row.display_name),
      embedding: openEmbedding(String(row.sealed_embedding), `${row.site_id}/${row.employee_id}/${row.template_id}`, key),
    }));
    const pairs = similarPairs(faces, floor);
    pairs.forEach(pair => console.log(formatPair(pair)));
    console.log(`${pairs.length} pair(s) at or above ${floor.toFixed(2)} among ${faces.length} registered face(s).`);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error instanceof Error ? error.message : "Audit failed."); process.exit(1); });
}
