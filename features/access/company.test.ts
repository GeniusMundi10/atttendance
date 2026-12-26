// PURPOSE: Verify the company partition: per-company codes, signup scope and operator reach, on synthetic rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  AccessDeniedError, approveSignup, assertSameCompany, authorizeReceiptRead, listReadableEmployees,
  listSignupRequests, requestSignup, resolveAuthenticatedSubject,
} from './access.ts';

test('company partition', { skip: !process.env.ACCESS_TEST_DATABASE_URL && 'Set ACCESS_TEST_DATABASE_URL for PostgreSQL test' }, async () => {
  const pg = await import('pg');
  const client = new pg.default.Client({ connectionString: process.env.ACCESS_TEST_DATABASE_URL });
  const schema = `company_test_${randomUUID().replaceAll('-', '')}`;
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    for (const file of ['001_access.sql', '002_employee_code.sql', '003_signup_requests.sql', '009_company.sql', '011_default_manager.sql']) {
      await client.query(await readFile(fileURLToPath(new URL('./migrations/' + file, import.meta.url)), 'utf8'));
    }
    const provider = 'test-issuer';
    const eltSite = randomUUID(), gbOther = randomUUID(), gbSite = randomUUID();
    await client.query('INSERT INTO access_sites (id, name) VALUES ($1, $2), ($3, $4), ($5, $6)', [eltSite, 'A ELT', gbOther, 'B Other', gbSite, 'Z Growbro']);
    await client.query("UPDATE access_companies SET default_site_id = $1 WHERE code = 'GROWBRO'", [gbSite]);
    const person = async (name: string, company: string, role?: 'HR' | 'ADMIN') => {
      const id = randomUUID();
      await client.query('INSERT INTO access_employees (id, display_name, company) VALUES ($1, $2, $3)', [id, name, company]);
      await client.query('INSERT INTO access_subject_links (auth_provider, auth_subject, employee_id) VALUES ($1, $2, $3)', [provider, id, id]);
      if (role) await client.query('INSERT INTO access_operator_roles (employee_id, role) VALUES ($1, $2)', [id, role]);
      return { id, actor: await resolveAuthenticatedSubject(client, { authProvider: provider, authSubject: id, aal: 'aal2' }) };
    };
    const eltAdmin = await person('Elt Admin', 'ELT', 'ADMIN');
    const gbAdmin = await person('Gb Admin', 'GROWBRO', 'ADMIN');
    const eltStaff = await person('Elt Staff', 'ELT');
    assert.equal(eltAdmin.actor.company, 'ELT');
    assert.equal(gbAdmin.actor.company, 'GROWBRO');
    const codes = await client.query("SELECT employee_code FROM access_employees WHERE company = 'GROWBRO'");
    assert.equal(codes.rows[0]!.employee_code, 'GB00001');

    const sign = (subject: string) => ({ authProvider: provider, authSubject: subject, email: `${subject}@example.invalid` });
    assert.equal((await requestSignup(client, sign('gb2'), 'Grow Two', 'GROWBRO')).company, 'GROWBRO');
    assert.equal((await requestSignup(client, sign('gb3'), 'Grow Three', 'GROWBRO')).company, 'GROWBRO');
    assert.equal((await requestSignup(client, sign('old'), 'Old Client')).company, 'ELT');
    await assert.rejects(requestSignup(client, sign('bad'), 'Nobody', 'NOPE'), RangeError);

    const gbList = await listSignupRequests(client, gbAdmin.actor);
    assert.deepEqual(gbList.map(r => r.displayName), ['Grow Two', 'Grow Three']);
    const eltList = await listSignupRequests(client, eltAdmin.actor);
    assert.deepEqual(eltList.map(r => r.displayName), ['Old Client']);
    await assert.rejects(approveSignup(client, eltAdmin.actor, gbList[0]!.requestId), AccessDeniedError);
    await assert.rejects(approveSignup(client, gbAdmin.actor, eltList[0]!.requestId), AccessDeniedError);

    const first = await approveSignup(client, gbAdmin.actor, gbList[0]!.requestId);
    const second = await approveSignup(client, gbAdmin.actor, gbList[1]!.requestId);
    assert.equal(first.employeeCode, 'GB00002');
    assert.equal(second.employeeCode, 'GB00003');
    assert.match((await approveSignup(client, eltAdmin.actor, eltList[0]!.requestId)).employeeCode, /^ELT\d{5}$/);
    const site = await client.query('SELECT site_id FROM access_employee_sites WHERE employee_id = $1', [first.employeeId]);
    assert.deepEqual(site.rows.map(r => r.site_id), [gbSite]);
    assert.equal((await requestSignup(client, sign('gb2'), 'x', 'GROWBRO')).company, 'GROWBRO');

    const eltNames = (await listReadableEmployees(client, eltAdmin.actor)).map(e => e.employeeId);
    assert.ok(eltNames.includes(eltStaff.id) && !eltNames.includes(gbAdmin.id) && !eltNames.includes(first.employeeId));
    await authorizeReceiptRead(client, { actor: eltAdmin.actor, employeeId: eltStaff.id });
    await assert.rejects(authorizeReceiptRead(client, { actor: eltAdmin.actor, employeeId: gbAdmin.id }), AccessDeniedError);
    await assert.rejects(authorizeReceiptRead(client, { actor: gbAdmin.actor, employeeId: eltStaff.id }), AccessDeniedError);
    await assertSameCompany(client, gbAdmin.actor, first.employeeId);
    await assert.rejects(assertSameCompany(client, gbAdmin.actor, eltStaff.id), AccessDeniedError);
    await assert.rejects(assertSameCompany(client, gbAdmin.actor, randomUUID()), AccessDeniedError);
  } finally {
    await client.query('RESET search_path');
    await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  }
});
