'use strict';
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const SCHEMA = require('./schema');
const pbkdf2 = promisify(crypto.pbkdf2);

const ITER = 120000;
const SESSION_HOURS = 12;
const ROLES = ['admin', 'staff', 'viewer'];

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => new HttpError(400, m);

// ---------- helpers ----------
const nowIso = () => new Date().toISOString();
function b64u(buf) { return Buffer.from(buf).toString('base64url'); }

async function hashPw(pw) {
  const salt = crypto.randomBytes(16);
  const h = await pbkdf2(pw, salt, ITER, 32, 'sha256');
  return ['pbkdf2', ITER, salt.toString('base64'), h.toString('base64')].join('$');
}
async function checkPw(pw, stored) {
  const [kind, it, salt, hash] = String(stored).split('$');
  if (kind !== 'pbkdf2') return false;
  const h = await pbkdf2(pw, Buffer.from(salt, 'base64'), Number(it), 32, 'sha256');
  const a = Buffer.from(hash, 'base64');
  return a.length === h.length && crypto.timingSafeEqual(a, h);
}
function sign(secret, payload) {
  const body = b64u(JSON.stringify(payload));
  const mac = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return body + '.' + mac;
}
function verify(secret, token) {
  if (typeof token !== 'string') return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const want = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(mac), b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!p.exp || p.exp < Date.now()) return null;
    return p;
  } catch { return null; }
}

function str(v, name, { max = 200, required = false } = {}) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw bad(name + ' must be text');
  v = v.trim();
  if (required && !v) throw bad(name + ' is required');
  if (v.length > max) throw bad(name + ' is too long');
  return v;
}
function int(v, name, { min = 0, max = 1e9, required = true } = {}) {
  if (v === undefined || v === null || v === '') { if (required) throw bad(name + ' is required'); return null; }
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(name + ' is invalid');
  return n;
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
function date(v, name, required = true) {
  if (!v && !required) return '';
  if (typeof v !== 'string' || !DATE_RE.test(v) || isNaN(Date.parse(v + 'T00:00:00Z'))) throw bad(name + ' must be YYYY-MM-DD');
  return v;
}
function addMinutes(local, minutes) {
  const d = new Date(local + ':00Z');
  d.setUTCMinutes(d.getUTCMinutes() + minutes);
  return d.toISOString().slice(0, 16);
}
function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // block spreadsheet formula injection
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCsv(cols, rows) {
  return '\ufeff' + [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n') + '\r\n';
}
const money = (c) => (c / 100).toFixed(2);

function need(user, roles) {
  if (!user) throw new HttpError(401, 'Sign in required');
  if (!roles.includes(user.role)) throw new HttpError(403, 'Your role cannot do this');
}

// ---------- app ----------
function createApp(db, { secret, setupKey = '' }) {
  if (!secret || secret.length < 16) throw new Error('SESSION_SECRET must be at least 16 characters');
  let ready = null;
  const init = () => (ready ||= (async () => { for (const s of SCHEMA) await db.query(s); })().catch((e) => { ready = null; throw e; }));

  async function audit(user, action, entity, entityId, detail = '') {
    try { await db.query('INSERT INTO audit(ts,user_id,action,entity,entity_id,detail) VALUES (?,?,?,?,?,?)', [nowIso(), user ? user.id : null, action, entity, entityId, detail]); } catch { /* audit must not break the request */ }
  }
  const one = async (sql, args) => (await db.query(sql, args)).rows[0] || null;

  async function authenticate(headers) {
    const h = headers.authorization || headers.Authorization || '';
    const m = /^Bearer (.+)$/.exec(h);
    if (!m) return null;
    const p = verify(secret, m[1]);
    if (!p) return null;
    const u = await one('SELECT id, username, name, role, active FROM users WHERE id = ?', [p.uid]);
    if (!u || !u.active) return null;
    return u;
  }
  const publicUser = (u) => ({ id: u.id, username: u.username, name: u.name, role: u.role, active: !!u.active });
  const sessionFor = (u) => ({ token: sign(secret, { uid: u.id, exp: Date.now() + SESSION_HOURS * 3600e3 }), user: publicUser(u) });

  function validatePassword(pw) {
    if (typeof pw !== 'string' || pw.length < 8) throw bad('Password must be at least 8 characters');
    if (pw.length > 200) throw bad('Password is too long');
  }
  function validateUsername(u) {
    u = str(u, 'username', { required: true, max: 40 }).toLowerCase();
    if (!/^[a-z0-9._-]{3,40}$/.test(u)) throw bad('Username: 3 to 40 letters, numbers, dot, dash or underscore');
    return u;
  }

  const routes = [];
  const route = (method, pattern, roles, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), roles, fn });

  // ----- public -----
  route('GET', '/health', null, async () => ({ ok: true }));
  route('GET', '/setup-status', null, async () => {
    const r = await one('SELECT COUNT(*) AS n FROM users');
    return { needs_setup: r.n === 0, needs_key: !!setupKey };
  });
  route('POST', '/setup', null, async ({ body }) => {
    if (setupKey) {
      const a = Buffer.from(String(body.setup_key || '')), b = Buffer.from(setupKey);
      if (a.length !== b.length || !require('node:crypto').timingSafeEqual(a, b)) throw new HttpError(403, 'Setup key is wrong');
    }
    const name = str(body.name, 'name', { required: true, max: 80 });
    const username = validateUsername(body.username);
    validatePassword(body.password);
    const pw = await hashPw(body.password);
    const r = await db.query(
      "INSERT INTO users(username,name,role,pw,active,created_at) SELECT ?,?,'admin',?,1,? WHERE NOT EXISTS (SELECT 1 FROM users)",
      [username, name, pw, nowIso()]);
    if (!r.changes) throw new HttpError(409, 'Setup is already done');
    const u = await one('SELECT * FROM users WHERE username = ?', [username]);
    await audit(u, 'setup', 'user', u.id);
    return sessionFor(u);
  });
  route('POST', '/login', null, async ({ body }) => {
    const username = str(body.username, 'username', { required: true, max: 40 }).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    const att = await one('SELECT * FROM login_attempts WHERE username = ?', [username]);
    if (att && att.locked_until && att.locked_until > nowIso()) throw new HttpError(429, 'Too many failed attempts. Try again in a few minutes.');
    const u = await one('SELECT * FROM users WHERE username = ?', [username]);
    // run the hash even for unknown users so timing does not reveal them
    const ok = u ? await checkPw(password, u.pw) : (await checkPw(password, 'pbkdf2$1000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), false);
    if (!ok || !u.active) {
      const fails = (att ? att.fails : 0) + 1;
      const lock = fails >= 5 ? new Date(Date.now() + 10 * 60e3).toISOString() : '';
      await db.query('INSERT INTO login_attempts(username,fails,locked_until) VALUES (?,?,?) ON CONFLICT(username) DO UPDATE SET fails=excluded.fails, locked_until=excluded.locked_until', [username, lock ? 0 : fails, lock]);
      throw new HttpError(401, 'Wrong username or password');
    }
    await db.query('DELETE FROM login_attempts WHERE username = ?', [username]);
    await audit(u, 'login', 'user', u.id);
    return sessionFor(u);
  });

  // ----- any signed in user -----
  const ALL = ROLES;
  route('GET', '/me', ALL, async ({ user }) => publicUser(user));
  route('POST', '/password', ALL, async ({ user, body }) => {
    validatePassword(body.new_password);
    const u = await one('SELECT * FROM users WHERE id = ?', [user.id]);
    if (!(await checkPw(String(body.current_password || ''), u.pw))) throw new HttpError(403, 'Current password is wrong');
    await db.query('UPDATE users SET pw = ? WHERE id = ?', [await hashPw(body.new_password), user.id]);
    await audit(user, 'password_change', 'user', user.id);
    return { ok: true };
  });

  // ----- users (admin) -----
  route('GET', '/users', ['admin'], async () => ({ users: (await db.query('SELECT id, username, name, role, active, created_at FROM users ORDER BY name')).rows }));
  route('POST', '/users', ['admin'], async ({ user, body }) => {
    const username = validateUsername(body.username);
    const name = str(body.name, 'name', { required: true, max: 80 });
    if (!ROLES.includes(body.role)) throw bad('role is invalid');
    validatePassword(body.password);
    try {
      const r = await db.query('INSERT INTO users(username,name,role,pw,active,created_at) VALUES (?,?,?,?,1,?)', [username, name, body.role, await hashPw(body.password), nowIso()]);
      await audit(user, 'create', 'user', r.lastId, username + ' as ' + body.role);
      return { id: r.lastId };
    } catch (e) { if (e.unique) throw new HttpError(409, 'That username is taken'); throw e; }
  });
  route('PATCH', '/users/:id', ['admin'], async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const target = await one('SELECT * FROM users WHERE id = ?', [id]);
    if (!target) throw new HttpError(404, 'User not found');
    const sets = [], args = [];
    if (body.name !== undefined) { sets.push('name = ?'); args.push(str(body.name, 'name', { required: true, max: 80 })); }
    if (body.role !== undefined) { if (!ROLES.includes(body.role)) throw bad('role is invalid'); sets.push('role = ?'); args.push(body.role); }
    if (body.active !== undefined) { sets.push('active = ?'); args.push(body.active ? 1 : 0); }
    if (body.password !== undefined) { validatePassword(body.password); sets.push('pw = ?'); args.push(await hashPw(body.password)); }
    if (!sets.length) throw bad('Nothing to change');
    // never lock the clinic out: keep at least one active admin
    const demotes = (body.role !== undefined && body.role !== 'admin') || body.active === false || body.active === 0;
    if (target.role === 'admin' && target.active && demotes) {
      const r = await one("SELECT COUNT(*) AS n FROM users WHERE role='admin' AND active=1 AND id <> ?", [id]);
      if (r.n === 0) throw new HttpError(409, 'There must be at least one active admin');
    }
    await db.query('UPDATE users SET ' + sets.join(', ') + ' WHERE id = ?', [...args, id]);
    await audit(user, 'update', 'user', id, Object.keys(body).filter((k) => k !== 'password').join(',') + (body.password ? ',password' : ''));
    return { ok: true };
  });


  // ----- classes -----
  const WRITE = ['admin', 'staff'];
  const todayUtc = () => new Date().toISOString().slice(0, 10);
  const cents = (v, name) => { const n = Math.round(Number(v) * 100); if (!Number.isFinite(n) || n <= 0 || n > 1e9) throw bad(name + ' is invalid'); return n; };
  route('GET', '/classes', ALL, async () => ({ classes: (await db.query("SELECT c.*, (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id AND s.status = 'active') AS students FROM classes c ORDER BY c.name")).rows }));
  route('POST', '/classes', ['admin'], async ({ user, body }) => {
    const name = str(body.name, 'class name', { required: true, max: 60 }), teacher = str(body.teacher, 'teacher', { max: 80 });
    try {
      const r = await db.query('INSERT INTO classes(name,teacher,created_at) VALUES (?,?,?)', [name, teacher, nowIso()]);
      await audit(user, 'create', 'class', r.lastId, name);
      return { id: r.lastId };
    } catch (e) { if (e.unique) throw new HttpError(409, 'A class with this name exists'); throw e; }
  });
  route('PATCH', '/classes/:id', ['admin'], async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const c = await one('SELECT * FROM classes WHERE id = ?', [id]);
    if (!c) throw new HttpError(404, 'Class not found');
    const name = body.name === undefined ? c.name : str(body.name, 'class name', { required: true, max: 60 });
    const teacher = body.teacher === undefined ? c.teacher : str(body.teacher, 'teacher', { max: 80 });
    const active = body.active === undefined ? c.active : (body.active ? 1 : 0);
    try { await db.query('UPDATE classes SET name=?, teacher=?, active=? WHERE id=?', [name, teacher, active, id]); }
    catch (e) { if (e.unique) throw new HttpError(409, 'A class with this name exists'); throw e; }
    await audit(user, 'update', 'class', id);
    return { ok: true };
  });

  // ----- students -----
  const phone = (v) => { const p = str(v, 'guardian phone', { max: 30 }).replace(/[\s-]/g, ''); if (p && !/^\+?\d{7,15}$/.test(p)) throw bad('Guardian phone is invalid'); return p; };
  const S_SQL = `SELECT s.*, c.name AS class_name,
    COALESCE((SELECT SUM(f.amount - f.paid) FROM fees f WHERE f.student_id = s.id AND f.cancelled = 0), 0) AS balance
    FROM students s LEFT JOIN classes c ON c.id = s.class_id`;
  async function classOk(id) {
    if (id === null || id === undefined || id === '') return null;
    const n = int(id, 'class', { min: 1 });
    if (!(await one('SELECT 1 AS x FROM classes WHERE id = ? AND active = 1', [n]))) throw bad('Class not found');
    return n;
  }
  route('GET', '/students', ALL, async ({ query }) => {
    const where = [], args = [];
    if (query.class_id) { where.push('s.class_id = ?'); args.push(int(query.class_id, 'class', { min: 1 })); }
    if (query.status) { if (!['active', 'left'].includes(query.status)) throw bad('status is invalid'); where.push('s.status = ?'); args.push(query.status); }
    if (query.owing) where.push('balance > 0');
    const q = str(query.q || '', 'q', { max: 80 });
    if (q) { const like = '%' + q.replace(/[%_\\]/g, (c) => '\\' + c) + '%'; where.push("(s.name LIKE ? ESCAPE '\\' OR s.code LIKE ? ESCAPE '\\' OR s.guardian_name LIKE ? ESCAPE '\\' OR s.guardian_phone LIKE ? ESCAPE '\\')"); args.push(like, like, like, like); }
    const sql = 'SELECT * FROM (' + S_SQL + ') s' + (where.length ? ' WHERE ' + where.join(' AND ').replace(/s\.balance/g, 'balance') : '') + ' ORDER BY s.name LIMIT 500';
    return { students: (await db.query(sql.replace(/\bs\.(class_id|status|name|code|guardian_name|guardian_phone)\b/g, 's.$1'), args)).rows };
  });
  route('POST', '/students', WRITE, async ({ user, body }) => {
    const f = { code: str(body.code, 'student code', { required: true, max: 30 }).toUpperCase(), name: str(body.name, 'name', { required: true, max: 100 }),
      guardian_name: str(body.guardian_name, 'guardian name', { max: 100 }), guardian_phone: phone(body.guardian_phone), notes: str(body.notes, 'notes', { max: 500 }) };
    const cid = await classOk(body.class_id);
    try {
      const r = await db.query('INSERT INTO students(code,name,guardian_name,guardian_phone,class_id,notes,created_at) VALUES (?,?,?,?,?,?,?)', [f.code, f.name, f.guardian_name, f.guardian_phone, cid, f.notes, nowIso()]);
      await audit(user, 'create', 'student', r.lastId, f.code);
      return { id: r.lastId };
    } catch (e) { if (e.unique) throw new HttpError(409, 'This student code is already used'); throw e; }
  });
  route('GET', '/students/:id', ALL, async ({ params }) => {
    const id = int(params.id, 'id', { min: 1 });
    const s = await one(S_SQL + ' WHERE s.id = ?', [id]);
    if (!s) throw new HttpError(404, 'Student not found');
    const fees = (await db.query('SELECT * FROM fees WHERE student_id = ? ORDER BY due_on DESC, id DESC', [id])).rows;
    const payments = (await db.query('SELECT p.*, f.title, u.name AS by_name FROM payments p JOIN fees f ON f.id = p.fee_id LEFT JOIN users u ON u.id = p.user_id WHERE f.student_id = ? ORDER BY p.id DESC', [id])).rows;
    const att = (await db.query("SELECT status, COUNT(*) AS n FROM attendance WHERE student_id = ? GROUP BY status", [id])).rows;
    const recent = (await db.query('SELECT day, status, note FROM attendance WHERE student_id = ? ORDER BY day DESC LIMIT 14', [id])).rows;
    return { student: s, fees, payments, attendance: { counts: Object.fromEntries(att.map((a) => [a.status, a.n])), recent } };
  });
  route('PATCH', '/students/:id', WRITE, async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const s = await one('SELECT * FROM students WHERE id = ?', [id]);
    if (!s) throw new HttpError(404, 'Student not found');
    const f = {
      name: body.name === undefined ? s.name : str(body.name, 'name', { required: true, max: 100 }),
      guardian_name: body.guardian_name === undefined ? s.guardian_name : str(body.guardian_name, 'guardian name', { max: 100 }),
      guardian_phone: body.guardian_phone === undefined ? s.guardian_phone : phone(body.guardian_phone),
      notes: body.notes === undefined ? s.notes : str(body.notes, 'notes', { max: 500 }),
      status: body.status === undefined ? s.status : body.status,
      class_id: body.class_id === undefined ? s.class_id : await classOk(body.class_id)
    };
    if (!['active', 'left'].includes(f.status)) throw bad('status is invalid');
    await db.query('UPDATE students SET name=?, guardian_name=?, guardian_phone=?, notes=?, status=?, class_id=? WHERE id=?', [f.name, f.guardian_name, f.guardian_phone, f.notes, f.status, f.class_id, id]);
    await audit(user, 'update', 'student', id, f.status !== s.status ? 'status ' + f.status : '');
    return { ok: true };
  });

  // ----- fees and payments -----
  route('POST', '/students/:id/fees', WRITE, async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const s = await one('SELECT * FROM students WHERE id = ?', [id]);
    if (!s) throw new HttpError(404, 'Student not found');
    if (s.status !== 'active') throw new HttpError(409, 'Student has left');
    const title = str(body.title, 'title', { required: true, max: 100 });
    const amount = cents(body.amount, 'amount');
    const due = date(body.due_on, 'due date');
    const r = await db.query('INSERT INTO fees(student_id,title,amount,due_on,created_at) VALUES (?,?,?,?,?)', [id, title, amount, due, nowIso()]);
    await audit(user, 'create', 'fee', r.lastId, title + ' ' + amount / 100);
    return { id: r.lastId };
  });
  route('GET', '/fees', ALL, async ({ query }) => {
    const today = date(query.today || todayUtc(), 'today');
    const f = query.filter || 'unpaid';
    if (!['unpaid', 'overdue', 'paid', 'all'].includes(f)) throw bad('filter is invalid');
    const where = ['f.cancelled = 0'], args = [];
    if (f === 'unpaid') where.push('f.paid < f.amount'); else if (f === 'overdue') { where.push('f.paid < f.amount AND f.due_on < ?'); args.push(today); } else if (f === 'paid') where.push('f.paid = f.amount');
    const r = await db.query('SELECT f.*, s.name AS student_name, s.code, s.guardian_phone, c.name AS class_name FROM fees f JOIN students s ON s.id = f.student_id LEFT JOIN classes c ON c.id = s.class_id WHERE ' + where.join(' AND ') + ' ORDER BY f.due_on, f.id LIMIT 300', args);
    return { fees: r.rows };
  });
  route('POST', '/fees/:id/cancel', ['admin'], async ({ user, params }) => {
    const id = int(params.id, 'id', { min: 1 });
    const f = await one('SELECT * FROM fees WHERE id = ?', [id]);
    if (!f) throw new HttpError(404, 'Fee not found');
    if (f.paid > 0) throw new HttpError(409, 'This fee has payments. Void them first.');
    const r = await db.query('UPDATE fees SET cancelled = 1 WHERE id = ? AND paid = 0 AND cancelled = 0', [id]);
    if (!r.changes) throw new HttpError(409, 'Fee is already cancelled');
    await audit(user, 'cancel', 'fee', id);
    return { ok: true };
  });
  // the guard is inside the UPDATE, so two cashiers cannot overpay the same fee
  route('POST', '/fees/:id/payments', WRITE, async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const amount = cents(body.amount, 'amount');
    const method = ['cash', 'card', 'transfer'].includes(body.method) ? body.method : null;
    if (!method) throw bad('Payment method is invalid');
    const paid_on = body.paid_on ? date(body.paid_on, 'date') : todayUtc();
    const f = await one('SELECT * FROM fees WHERE id = ?', [id]);
    if (!f || f.cancelled) throw new HttpError(404, 'Fee not found');
    const u = await db.query('UPDATE fees SET paid = paid + ? WHERE id = ? AND cancelled = 0 AND paid + ? <= amount', [amount, id, amount]);
    if (!u.changes) throw new HttpError(409, 'Amount is more than the balance (' + ((f.amount - f.paid) / 100).toFixed(2) + ')');
    const r = await db.query('INSERT INTO payments(fee_id,amount,method,paid_on,user_id,created_at) VALUES (?,?,?,?,?,?)', [id, amount, method, paid_on, user.id, nowIso()]);
    const receipt = 'R-' + String(r.lastId).padStart(6, '0');
    await db.query('UPDATE payments SET receipt_no = ? WHERE id = ?', [receipt, r.lastId]);
    await audit(user, 'pay', 'fee', id, receipt + ' ' + amount / 100);
    return { id: r.lastId, receipt_no: receipt };
  });
  route('POST', '/payments/:id/void', ['admin'], async ({ user, params, body }) => {
    const id = int(params.id, 'id', { min: 1 });
    const reason = str(body.reason, 'reason', { required: true, max: 200 });
    const p = await one('SELECT * FROM payments WHERE id = ?', [id]);
    if (!p) throw new HttpError(404, 'Payment not found');
    const r = await db.query('UPDATE payments SET voided = 1, void_reason = ? WHERE id = ? AND voided = 0', [reason, id]);
    if (!r.changes) throw new HttpError(409, 'Payment is already void');
    await db.query('UPDATE fees SET paid = paid - ? WHERE id = ?', [p.amount, p.fee_id]);
    await audit(user, 'void', 'payment', id, reason);
    return { ok: true };
  });

  // ----- attendance -----
  route('GET', '/attendance', ALL, async ({ query }) => {
    const cid = int(query.class_id, 'class', { min: 1 });
    const day = date(query.day || todayUtc(), 'day');
    const r = await db.query("SELECT s.id AS student_id, s.name, s.code, a.status, a.note FROM students s LEFT JOIN attendance a ON a.student_id = s.id AND a.day = ? WHERE s.class_id = ? AND s.status = 'active' ORDER BY s.name", [day, cid]);
    return { day, roster: r.rows };
  });
  route('POST', '/attendance', WRITE, async ({ user, body }) => {
    const cid = int(body.class_id, 'class', { min: 1 });
    const day = date(body.day, 'day');
    if (day > todayUtc()) throw bad('Date cannot be in the future');
    if (!Array.isArray(body.marks) || !body.marks.length || body.marks.length > 300) throw bad('marks are invalid');
    const ids = new Set((await db.query("SELECT id FROM students WHERE class_id = ? AND status = 'active'", [cid])).rows.map((x) => x.id));
    for (const m of body.marks) {
      if (!ids.has(m.student_id)) throw bad('A student is not in this class');
      if (!['present', 'absent', 'late', 'excused'].includes(m.status)) throw bad('Attendance status is invalid');
    }
    for (const m of body.marks) {
      await db.query('INSERT INTO attendance(student_id,day,status,note,user_id,ts) VALUES (?,?,?,?,?,?) ON CONFLICT(student_id,day) DO UPDATE SET status = excluded.status, note = excluded.note, user_id = excluded.user_id, ts = excluded.ts',
        [m.student_id, day, m.status, str(m.note || '', 'note', { max: 200 }), user.id, nowIso()]);
    }
    await audit(user, 'attendance', 'class', cid, day + ' ' + body.marks.length + ' marks');
    return { saved: body.marks.length };
  });

  // ----- dashboard, audit, export -----
  route('GET', '/dashboard', ALL, async ({ query }) => {
    const today = date(query.today || todayUtc(), 'today');
    const n = async (sql, args = []) => (await one(sql, args)).n || 0;
    const marked = (await db.query("SELECT status, COUNT(*) AS n FROM attendance WHERE day = ? GROUP BY status", [today])).rows;
    const by = Object.fromEntries(marked.map((m) => [m.status, m.n]));
    const unmarked = (await db.query("SELECT c.id, c.name, (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id AND s.status='active') AS total, (SELECT COUNT(*) FROM attendance a JOIN students s ON s.id = a.student_id WHERE s.class_id = c.id AND a.day = ?) AS done FROM classes c WHERE c.active = 1 ORDER BY c.name", [today])).rows.filter((c) => c.total > 0 && c.done < c.total);
    return {
      students: await n("SELECT COUNT(*) AS n FROM students WHERE status = 'active'"),
      classes: await n('SELECT COUNT(*) AS n FROM classes WHERE active = 1'),
      owed: await n('SELECT SUM(amount - paid) AS n FROM fees WHERE cancelled = 0'),
      overdue: await n('SELECT SUM(amount - paid) AS n FROM fees WHERE cancelled = 0 AND paid < amount AND due_on < ?', [today]),
      collected_month: await n("SELECT SUM(amount) AS n FROM payments WHERE voided = 0 AND substr(paid_on,1,7) = ?", [today.slice(0, 7)]),
      present_today: (by.present || 0) + (by.late || 0), absent_today: by.absent || 0, late_today: by.late || 0,
      unmarked
    };
  });
  route('GET', '/audit', ['admin'], async () => ({ audit: (await db.query('SELECT a.*, u.username FROM audit a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 200')).rows }));
  const EXPORTS = {
    students: { cols: ['code', 'name', 'class_name', 'guardian_name', 'guardian_phone', 'status', 'balance'], sql: S_SQL + ' ORDER BY s.name', money: ['balance'] },
    fees: { cols: ['code', 'student_name', 'title', 'amount', 'paid', 'due_on', 'cancelled'], sql: 'SELECT s.code, s.name AS student_name, f.title, f.amount, f.paid, f.due_on, f.cancelled FROM fees f JOIN students s ON s.id=f.student_id ORDER BY f.due_on, f.id', money: ['amount', 'paid'] },
    payments: { cols: ['receipt_no', 'paid_on', 'code', 'student_name', 'title', 'amount', 'method', 'voided', 'void_reason'], sql: 'SELECT p.receipt_no, p.paid_on, s.code, s.name AS student_name, f.title, p.amount, p.method, p.voided, p.void_reason FROM payments p JOIN fees f ON f.id=p.fee_id JOIN students s ON s.id=f.student_id ORDER BY p.id', money: ['amount'] },
    attendance: { cols: ['day', 'code', 'name', 'class_name', 'status', 'note'], sql: 'SELECT a.day, s.code, s.name, c.name AS class_name, a.status, a.note FROM attendance a JOIN students s ON s.id=a.student_id LEFT JOIN classes c ON c.id=s.class_id ORDER BY a.day, s.name', money: [] }
  };
  route('GET', '/export/:kind', ALL, async ({ user, params }) => {
    const e = EXPORTS[params.kind];
    if (!e) throw new HttpError(404, 'Unknown export');
    const rows = (await db.query(e.sql)).rows.map((r) => { const o = Object.assign({}, r); for (const k of e.money) o[k] = (r[k] / 100).toFixed(2); return o; });
    await audit(user, 'export', params.kind, null, rows.length + ' rows');
    return { csv: toCsv(e.cols, rows), filename: 'school-' + params.kind + '-' + todayUtc() + '.csv' };
  });

  // ----- dispatcher -----
  async function handle({ method, path, query = {}, headers = {}, body }) {
    try {
      await init();
      path = path.replace(/^\/api/, '').replace(/\/+$/, '') || '/';
      for (const r of routes) {
        if (r.method !== method) continue;
        const m = r.re.exec(path);
        if (!m) continue;
        let user = null;
        if (r.roles) { user = await authenticate(headers); need(user, r.roles); }
        if (method !== 'GET' && (body === undefined || body === null || typeof body !== 'object' || Array.isArray(body))) body = {};
        const out = await r.fn({ user, params: m.groups || {}, query, body: body || {} });
        if (out && out.csv !== undefined) return { status: 200, headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="' + out.filename + '"' }, text: out.csv };
        return { status: 200, json: out };
      }
      return { status: 404, json: { error: 'Not found' } };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, json: { error: e.message } };
      console.error('server error', e && e.message);
      return { status: 500, json: { error: 'Server error' } };
    }
  }
  return { handle };
}

module.exports = { createApp, hashPw, checkPw, addMinutes, toCsv };
