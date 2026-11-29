'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../lib/app');
const { createSqlite } = require('../lib/db-sqlite');

async function setup() {
  const app = createApp(createSqlite(':memory:'), { secret: 'test-secret-test-secret', setupKey: 'key-123' });
  const call = async (method, path, body, token, query) => {
    const r = await app.handle({ method, path, body, query: query || {}, headers: token ? { authorization: 'Bearer ' + token } : {} });
    return { status: r.status, body: r.json, text: r.text, headers: r.headers };
  };
  const admin = (await call('POST', '/api/setup', { name: 'Admin', username: 'admin', password: 'admin-pass-1', setup_key: 'key-123' })).body.token;
  const mk = async (username, role) => {
    const r = await call('POST', '/api/users', { username, name: username, role, password: 'password-' + username }, admin);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { id: r.body.id, token: (await call('POST', '/api/login', { username, password: 'password-' + username })).body.token };
  };
  return { call, admin, s: await mk('mona', 'staff'), s2: await mk('omar', 'staff'), v: await mk('viewer1', 'viewer') };
}
const day = (n) => new Date(Date.now() + n * 86400e3).toISOString().slice(0, 10);
async function cls(c, name = 'Grade 5A') { const r = await c.call('POST', '/api/classes', { name, teacher: 'Ms Laila' }, c.admin); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id; }
async function stu(c, o) { const r = await c.call('POST', '/api/students', Object.assign({ code: 's-100', name: 'Adam Samy', guardian_name: 'Samy Ali', guardian_phone: '0100 111 2222' }, o), c.s.token); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id; }

test('setup needs the key; lockout; auth required', async () => {
  const app = createApp(createSqlite(':memory:'), { secret: 'test-secret-test-secret', setupKey: 'key-123' });
  const call = (m, p, b) => app.handle({ method: m, path: p, body: b, query: {}, headers: {} });
  assert.equal((await call('GET', '/api/setup-status')).json.needs_key, true);
  assert.equal((await call('POST', '/api/setup', { name: 'X', username: 'evil', password: 'password-1' })).status, 403);
  assert.equal((await call('POST', '/api/setup', { name: 'X', username: 'evil', password: 'password-1', setup_key: 'nope' })).status, 403);
  assert.equal((await call('POST', '/api/setup', { name: 'X', username: 'owner', password: 'password-1', setup_key: 'key-123' })).status, 200);
  assert.equal((await call('POST', '/api/setup', { name: 'Y', username: 'owner2', password: 'password-1', setup_key: 'key-123' })).status, 409);
  const { call: c2 } = await setup();
  assert.equal((await c2('GET', '/api/students')).status, 401);
  for (let i = 0; i < 5; i++) assert.equal((await c2('POST', '/api/login', { username: 'admin', password: 'bad' + i })).status, 401);
  assert.equal((await c2('POST', '/api/login', { username: 'admin', password: 'admin-pass-1' })).status, 429);
});

test('classes admin only; students: roles, unique code, validation, class check', async () => {
  const c = await setup();
  assert.equal((await c.call('POST', '/api/classes', { name: 'X' }, c.s.token)).status, 403);
  const k = await cls(c);
  assert.equal((await c.call('POST', '/api/classes', { name: 'Grade 5A' }, c.admin)).status, 409);
  const id = await stu(c, { class_id: k });
  assert.equal((await c.call('POST', '/api/students', { code: 'S-100', name: 'Dup' }, c.s.token)).status, 409, 'code is case-insensitive');
  assert.equal((await c.call('POST', '/api/students', { code: 's-101', name: 'V' }, c.v.token)).status, 403);
  assert.equal((await c.call('POST', '/api/students', { code: 's-102', name: '' }, c.s.token)).status, 400);
  assert.equal((await c.call('POST', '/api/students', { code: 's-103', name: 'A', guardian_phone: 'abc' }, c.s.token)).status, 400);
  assert.equal((await c.call('POST', '/api/students', { code: 's-104', name: 'A', class_id: 999 }, c.s.token)).status, 400);
  const list = (await c.call('GET', '/api/students', null, c.v.token)).body.students;
  assert.equal(list.length, 1); assert.equal(list[0].code, 'S-100'); assert.equal(list[0].class_name, 'Grade 5A'); assert.equal(list[0].guardian_phone, '01001112222');
  assert.equal((await c.call('PATCH', '/api/students/' + id, { status: 'left' }, c.s.token)).status, 200);
  assert.equal((await c.call('PATCH', '/api/students/' + id, { status: 'bogus' }, c.s.token)).status, 400);
  assert.equal((await c.call('GET', '/api/students/9999', null, c.v.token)).status, 404);
});

test('fees and payments: no overpay, receipt numbers, balance, void restores', async () => {
  const c = await setup();
  const id = await stu(c, {});
  const f = (await c.call('POST', `/api/students/${id}/fees`, { title: 'Term 1 tuition', amount: 1000.5, due_on: day(-5) }, c.s.token)).body.id;
  assert.equal((await c.call('POST', `/api/students/${id}/fees`, { title: 'x', amount: 0, due_on: day(1) }, c.s.token)).status, 400);
  assert.equal((await c.call('POST', `/api/students/${id}/fees`, { title: 'x', amount: 5, due_on: 'soon' }, c.s.token)).status, 400);
  assert.equal((await c.call('POST', `/api/students/${id}/fees`, { title: 'x', amount: 5, due_on: day(1) }, c.v.token)).status, 403);
  assert.equal((await c.call('GET', '/api/students/' + id, null, c.v.token)).body.student.balance, 100050);
  const p1 = await c.call('POST', `/api/fees/${f}/payments`, { amount: 400, method: 'cash' }, c.s.token);
  assert.equal(p1.status, 200); assert.match(p1.body.receipt_no, /^R-\d{6}$/);
  assert.equal((await c.call('POST', `/api/fees/${f}/payments`, { amount: 700, method: 'cash' }, c.s.token)).status, 409, 'more than balance');
  assert.equal((await c.call('POST', `/api/fees/${f}/payments`, { amount: 10, method: 'gold' }, c.s.token)).status, 400);
  const both = await Promise.all([c.call('POST', `/api/fees/${f}/payments`, { amount: 400, method: 'card' }, c.s.token), c.call('POST', `/api/fees/${f}/payments`, { amount: 400, method: 'card' }, c.s2.token)]);
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409], 'two cashiers cannot overpay');
  assert.equal((await c.call('GET', '/api/students/' + id, null, c.v.token)).body.student.balance, 20050);
  assert.equal((await c.call('POST', `/api/payments/${p1.body.id}/void`, { reason: 'wrong child' }, c.s.token)).status, 403);
  assert.equal((await c.call('POST', `/api/payments/${p1.body.id}/void`, {}, c.admin)).status, 400);
  assert.equal((await c.call('POST', `/api/payments/${p1.body.id}/void`, { reason: 'wrong child' }, c.admin)).status, 200);
  assert.equal((await c.call('POST', `/api/payments/${p1.body.id}/void`, { reason: 'again' }, c.admin)).status, 409);
  assert.equal((await c.call('GET', '/api/students/' + id, null, c.v.token)).body.student.balance, 60050);
  assert.equal((await c.call('POST', `/api/fees/${f}/cancel`, {}, c.admin)).status, 409, 'has payments');
});

test('fee lists: overdue, unpaid, paid; cancel unpaid fee', async () => {
  const c = await setup();
  const id = await stu(c, {});
  const mk = async (t, d) => (await c.call('POST', `/api/students/${id}/fees`, { title: t, amount: 100, due_on: day(d) }, c.s.token)).body.id;
  const late = await mk('Late', -3), soon = await mk('Soon', 10), done = await mk('Done', -9);
  await c.call('POST', `/api/fees/${done}/payments`, { amount: 100, method: 'transfer' }, c.s.token);
  const q = async (filter) => (await c.call('GET', '/api/fees', null, c.v.token, { filter })).body.fees.map((x) => x.title).sort();
  assert.deepEqual(await q('overdue'), ['Late']);
  assert.deepEqual(await q('unpaid'), ['Late', 'Soon']);
  assert.deepEqual(await q('paid'), ['Done']);
  assert.equal((await c.call('GET', '/api/fees', null, c.v.token, { filter: 'x' })).status, 400);
  assert.equal((await c.call('POST', `/api/fees/${soon}/cancel`, {}, c.admin)).status, 200);
  assert.equal((await c.call('POST', `/api/fees/${soon}/cancel`, {}, c.admin)).status, 409);
  assert.deepEqual(await q('unpaid'), ['Late']);
  assert.equal(late > 0, true);
});

test('attendance: roster, upsert, validation, class membership, future date', async () => {
  const c = await setup();
  const k = await cls(c), k2 = await cls(c, 'Grade 6B');
  const a = await stu(c, { class_id: k }), b = await stu(c, { code: 's-200', name: 'Bassem', class_id: k }), o = await stu(c, { code: 's-300', name: 'Other', class_id: k2 });
  const post = (marks, d = day(0), tok = c.s.token, cid = k) => c.call('POST', '/api/attendance', { class_id: cid, day: d, marks }, tok);
  assert.equal((await post([{ student_id: a, status: 'present' }, { student_id: b, status: 'absent', note: 'sick' }])).status, 200);
  assert.equal((await post([{ student_id: o, status: 'present' }])).status, 400, 'not in class');
  assert.equal((await post([{ student_id: a, status: 'maybe' }])).status, 400);
  assert.equal((await post([{ student_id: a, status: 'present' }], day(1))).status, 400, 'future');
  assert.equal((await post([{ student_id: a, status: 'present' }], day(0), c.v.token)).status, 403);
  assert.equal((await post([])).status, 400);
  assert.equal((await post([{ student_id: b, status: 'late' }])).status, 200, 'update same day');
  const r = (await c.call('GET', '/api/attendance', null, c.v.token, { class_id: String(k), day: day(0) })).body.roster;
  assert.deepEqual(r.map((x) => [x.name, x.status]), [['Adam Samy', 'present'], ['Bassem', 'late']]);
  const d = (await c.call('GET', '/api/dashboard', null, c.v.token, { today: day(0) })).body;
  assert.equal(d.present_today, 2); assert.equal(d.late_today, 1); assert.equal(d.absent_today, 0);
  assert.deepEqual(d.unmarked.map((x) => x.name), ['Grade 6B']);
  const prof = (await c.call('GET', '/api/students/' + b, null, c.v.token)).body.attendance;
  assert.equal(prof.counts.late, 1);
});

test('dashboard money, search, export with formula guard, audit', async () => {
  const c = await setup();
  const id = await stu(c, { name: '=HYPERLINK("x")' }); await stu(c, { code: 's-9', name: 'Mona' });
  const f = (await c.call('POST', `/api/students/${id}/fees`, { title: 'Bus', amount: 300, due_on: day(-1) }, c.s.token)).body.id;
  await c.call('POST', `/api/fees/${f}/payments`, { amount: 100, method: 'cash' }, c.s.token);
  const d = (await c.call('GET', '/api/dashboard', null, c.v.token, { today: day(0) })).body;
  assert.equal(d.owed, 20000); assert.equal(d.overdue, 20000); assert.equal(d.collected_month >= 10000, true); assert.equal(d.students, 2);
  const q = async (query) => (await c.call('GET', '/api/students', null, c.v.token, query)).body.students.length;
  assert.equal(await q({ q: 'mon' }), 1); assert.equal(await q({ q: '%' }), 0); assert.equal(await q({ owing: '1' }), 1);
  const ex = await c.call('GET', '/api/export/students', null, c.v.token);
  assert.equal(ex.status, 200); assert.match(ex.text, /code,name/); assert.match(ex.text, /'=HYPERLINK/);
  assert.match((await c.call('GET', '/api/export/payments', null, c.v.token)).text, /R-000001/);
  assert.equal((await c.call('GET', '/api/export/nope', null, c.v.token)).status, 404);
  assert.equal((await c.call('GET', '/api/audit', null, c.s.token)).status, 403);
  assert.ok((await c.call('GET', '/api/audit', null, c.admin)).body.audit.some((x) => x.action === 'pay'));
});
