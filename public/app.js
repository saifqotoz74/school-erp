'use strict';
(function () {
  // ---------- tiny helpers ----------
  const $app = document.getElementById('app');
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (v === false || v === null || v === undefined) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) { if (kid === null || kid === undefined || kid === false) continue; el.append(kid.nodeType ? kid : document.createTextNode(String(kid))); }
    return el;
  }
  const money = (c) => (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const today = () => new Date().toLocaleDateString('en-CA');
  
  let session = null;
  try { session = JSON.parse(sessionStorage.getItem('school-desk-session') || 'null'); } catch { session = null; }
  const save = (s) => { session = s; if (s) sessionStorage.setItem('school-desk-session', JSON.stringify(s)); else sessionStorage.removeItem('school-desk-session'); };

  async function api(method, path, body, raw) {
    const res = await fetch('/api' + path, {
      method, headers: Object.assign({ 'content-type': 'application/json' }, session ? { authorization: 'Bearer ' + session.token } : {}),
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (raw && res.ok) return res;
    let j = {};
    try { j = await res.json(); } catch { /* not json */ }
    if (res.status === 401 && session) { save(null); render(); throw new Error('Session ended. Please sign in again.'); }
    if (!res.ok) throw new Error(j.error || 'Request failed (' + res.status + ')');
    return j;
  }
  function toast(msg) { const t = h('div', { class: 'toast', role: 'status' }, msg); document.body.append(t); setTimeout(() => t.remove(), 2600); }

  function modal(title, body) {
    const dlg = h('dialog', {}, h('h1', {}, title), body);
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg); dlg.showModal();
    return dlg;
  }
  function errBox() { return h('div', { class: 'err', role: 'alert', hidden: true }); }
  function showErr(box, e) { box.textContent = e.message || String(e); box.hidden = false; }
  // wrap a submit handler: disables the button, shows errors
  function form(fields, onSubmit, label, extra) {
    const err = errBox();
    const btn = h('button', { class: 'btn', type: 'submit' }, label);
    const f = h('form', { novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); err.hidden = true; btn.disabled = true;
      try { await onSubmit(Object.fromEntries(new FormData(f).entries())); } catch (x) { showErr(err, x); } finally { btn.disabled = false; }
    } }, err, fields, h('div', { class: 'row' }, btn, extra));
    return f;
  }
  const field = (label, name, opts = {}) => {
    const id = 'f-' + name + Math.random().toString(36).slice(2, 6);
    let input;
    if (opts.options) input = h('select', { id, name }, opts.options.map(([v, t]) => h('option', { value: v, selected: String(opts.value) === String(v) }, t)));
    else if (opts.area) input = h('textarea', { id, name, maxlength: opts.max }, opts.value || '');
    else input = h('input', { id, name, type: opts.type || 'text', value: opts.value, autocomplete: opts.auto || 'off', inputmode: opts.mode, min: opts.min, step: opts.step, maxlength: opts.max, required: opts.required });
    return h('div', { class: 'field' }, h('label', { for: id }, label), input);
  };

  // ---------- auth screens ----------
  async function authScreen() {
    let needs = false, needsKey = false;
    try { const st = await api('GET', '/setup-status'); needs = st.needs_setup; needsKey = st.needs_key; } catch (e) { $app.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'err' }, e.message))); return; }
    const f = needs
      ? form([field('Your name', 'name', { required: true, auto: 'name' }), field('Username', 'username', { required: true, auto: 'username' }), field('Password (8+ characters)', 'password', { type: 'password', auto: 'new-password' }), needsKey ? field('Setup key', 'setup_key', { type: 'password', required: true }) : null],
        async (v) => { save(await api('POST', '/setup', v)); render(); }, 'Create admin account')
      : form([field('Username', 'username', { required: true, auto: 'username' }), field('Password', 'password', { type: 'password', auto: 'current-password' })],
        async (v) => { save(await api('POST', '/login', v)); location.hash = '#/dashboard'; render(); }, 'Sign in');
    $app.replaceChildren(h('div', { class: 'auth' }, h('h1', {}, 'School Desk'),
      h('div', { class: 'card' }, needs ? h('p', { class: 'note' }, 'First run. This account becomes the admin and can add pharmacists and viewers.') : null, f)));
  }


  // ---------- shell ----------
  const NAV = [
    ['dashboard', 'Today', ['admin', 'staff', 'viewer']],
    ['students', 'Students', ['admin', 'staff', 'viewer']],
    ['attendance', 'Attendance', ['admin', 'staff', 'viewer']],
    ['fees', 'Fees', ['admin', 'staff', 'viewer']],
    ['team', 'Team', ['admin']],
    ['account', 'Account', ['admin', 'staff', 'viewer']]
  ];
  function shell(active, content) {
    const u = session.user;
    const nav = h('nav', { class: 'nav', 'aria-label': 'Main' }, h('div', { class: 'brand' }, 'School Desk'),
      NAV.filter((n) => n[2].includes(u.role)).map((n) => h('a', { href: '#/' + n[0], class: active === n[0] ? 'on' : '', 'aria-current': active === n[0] ? 'page' : false }, n[1])),
      h('div', { class: 'who' }, u.name, h('br'), u.role));
    $app.replaceChildren(h('div', { class: 'shell' }, nav, h('main', {}, content)));
  }
  const canWrite = () => session.user.role !== 'viewer';
  const isAdmin = () => session.user.role === 'admin';
  const stat = (n, label, cls) => h('div', { class: 'stat' }, h('b', { class: cls || '' }, n), h('span', {}, label));
  const todayStr = () => new Date().toLocaleDateString('en-CA');
  const when = (ts) => ts.slice(0, 16).replace('T', ' ') + ' UTC';
  const ST = { present: ['Present', 'ok'], absent: ['Absent', 'bad'], late: ['Late', 'warn'], excused: ['Excused', ''] };
  const cancelBtn = (dlg) => h('button', { class: 'btn alt', type: 'button', onclick: () => dlg.close() }, 'Close');
  const feeBadge = (f) => f.cancelled ? h('span', { class: 'badge' }, 'Cancelled') : f.paid >= f.amount ? h('span', { class: 'badge ok' }, 'Paid') : f.due_on < todayStr() ? h('span', { class: 'badge bad' }, 'Overdue') : h('span', { class: 'badge warn' }, 'Due ' + f.due_on.slice(5));
  async function classOptions(withAll) {
    const r = await api('GET', '/classes');
    return [withAll ? ['', 'All classes'] : ['', 'No class'], ...r.classes.filter((c) => c.active).map((c) => [String(c.id), c.name])];
  }

  async function viewDashboard() {
    const d = await api('GET', '/dashboard?today=' + todayStr());
    const stats = h('div', { class: 'stats' }, stat(d.students, 'Active students'), stat(money(d.owed), 'Fees owed'), stat(money(d.overdue), 'Overdue', d.overdue ? 'neg' : ''), stat(money(d.collected_month), 'Collected this month'), stat(d.present_today, 'Present today'), stat(d.absent_today, 'Absent today', d.absent_today ? 'neg' : ''));
    const list = h('div', { class: 'card' }, h('h2', {}, 'Attendance not finished today'), d.unmarked.length ? d.unmarked.map((c) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('a', { class: 't', href: '#/attendance/' + c.id }, c.name), h('div', { class: 'muted small' }, c.done + ' of ' + c.total + ' marked')), h('span', { class: 'badge warn' }, 'Open'))) : h('p', { class: 'muted' }, d.classes ? 'Every class is marked.' : 'No classes yet. An admin can add them in Team.'));
    shell('dashboard', [h('div', { class: 'row sp' }, h('h1', {}, 'Today'), canWrite() ? h('button', { class: 'btn', onclick: () => studentDialog() }, 'New student') : null), stats, list]);
  }

  async function studentDialog(x) {
    let dlg;
    const opts = await classOptions(false);
    const f = form([field('Student code', 'code', { value: x && x.code, required: true, max: 30 }), field('Name', 'name', { value: x && x.name, required: true, max: 100 }),
      field('Class', 'class_id', { options: opts, value: x && x.class_id ? String(x.class_id) : '' }),
      field('Guardian name', 'guardian_name', { value: x && x.guardian_name, max: 100 }), field('Guardian phone', 'guardian_phone', { type: 'tel', mode: 'tel', value: x && x.guardian_phone, max: 30 }),
      field('Notes', 'notes', { area: true, max: 500, value: x && x.notes }),
      x ? field('Status', 'status', { options: [['active', 'Active'], ['left', 'Left school']], value: x.status }) : null],
    async (v) => {
      const body = { name: v.name, guardian_name: v.guardian_name, guardian_phone: v.guardian_phone, notes: v.notes, class_id: v.class_id ? Number(v.class_id) : null };
      if (x) { body.status = v.status; await api('PATCH', '/students/' + x.id, body); } else { body.code = v.code; const r = await api('POST', '/students', body); location.hash = '#/student/' + r.id; }
      dlg.close(); toast('Saved'); render();
    }, 'Save', cancelBtn({ close: () => dlg.close() }));
    dlg = modal(x ? 'Edit student' : 'New student', f);
    if (x) f.querySelector('[name=code]').disabled = true;
  }

  async function viewStudents() {
    const opts = await classOptions(true);
    const q = h('input', { type: 'search', placeholder: 'Search name, code, guardian', 'aria-label': 'Search', class: 'grow' });
    const cl = h('select', { 'aria-label': 'Class' }, opts.map(([v, t]) => h('option', { value: v }, t)));
    const ow = h('select', { 'aria-label': 'Balance' }, [['', 'All balances'], ['1', 'Owing only']].map(([v, t]) => h('option', { value: v }, t)));
    const list = h('div', { class: 'card' });
    async function load() {
      const p = new URLSearchParams(); if (q.value.trim()) p.set('q', q.value.trim()); if (cl.value) p.set('class_id', cl.value); if (ow.value) p.set('owing', '1'); p.set('status', 'active');
      const r = await api('GET', '/students?' + p);
      list.replaceChildren(...(r.students.length ? r.students.map((s) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('a', { class: 't', href: '#/student/' + s.id }, s.name), h('div', { class: 'muted small' }, s.code + ' · ' + (s.class_name || 'No class'))), s.balance > 0 ? h('span', { class: 'badge warn' }, money(s.balance)) : null)) : [h('p', { class: 'muted' }, 'No students match.')]));
    }
    let t; const go = () => { clearTimeout(t); t = setTimeout(() => load().catch((e) => toast(e.message)), 200); };
    q.addEventListener('input', go); cl.addEventListener('change', go); ow.addEventListener('change', go);
    shell('students', [h('div', { class: 'row sp' }, h('h1', {}, 'Students'), canWrite() ? h('button', { class: 'btn', onclick: () => studentDialog() }, 'New student') : null), h('div', { class: 'row', style: 'margin-bottom:12px' }, q, cl, ow), list]);
    await load();
  }

  function feeDialog(sid) {
    let dlg;
    const f = form([field('What for', 'title', { required: true, max: 100, value: 'Tuition' }), field('Amount', 'amount', { type: 'number', mode: 'decimal', min: 0, step: '0.01' }), field('Due date', 'due_on', { type: 'date', value: todayStr() })],
      async (v) => { await api('POST', '/students/' + sid + '/fees', { title: v.title, amount: Number(v.amount), due_on: v.due_on }); dlg.close(); toast('Fee added'); render(); }, 'Add fee', cancelBtn({ close: () => dlg.close() }));
    dlg = modal('Add fee', f);
  }
  function payDialog(fee) {
    let dlg;
    const left = (fee.amount - fee.paid) / 100;
    const f = form([h('p', { class: 'muted' }, fee.title + ' · balance ' + money(fee.amount - fee.paid)), field('Amount', 'amount', { type: 'number', mode: 'decimal', min: 0, step: '0.01', value: left }),
      field('Method', 'method', { options: [['cash', 'Cash'], ['card', 'Card'], ['transfer', 'Bank transfer']], value: 'cash' }), field('Date', 'paid_on', { type: 'date', value: todayStr() })],
      async (v) => { const r = await api('POST', '/fees/' + fee.id + '/payments', { amount: Number(v.amount), method: v.method, paid_on: v.paid_on }); dlg.close(); toast('Receipt ' + r.receipt_no); render(); }, 'Take payment', cancelBtn({ close: () => dlg.close() }));
    dlg = modal('Take payment', f);
  }
  function reasonDialog(title, path, label) {
    let dlg;
    const f = form([field('Reason', 'reason', { area: true, max: 200, required: true })], async (v) => { await api('POST', path, { reason: v.reason }); dlg.close(); toast('Done'); render(); }, label, cancelBtn({ close: () => dlg.close() }));
    dlg = modal(title, f);
  }

  async function viewStudent(id) {
    const r = await api('GET', '/students/' + id);
    const s = r.student;
    const info = h('div', { class: 'card' }, h('div', { class: 'row sp' }, h('div', {}, h('h1', { style: 'margin-bottom:4px' }, s.name), h('div', { class: 'muted' }, s.code + ' · ' + (s.class_name || 'No class'))), s.status === 'left' ? h('span', { class: 'badge bad' }, 'Left') : s.balance > 0 ? h('span', { class: 'badge warn' }, money(s.balance) + ' owed') : h('span', { class: 'badge ok' }, 'Clear')),
      s.guardian_name || s.guardian_phone ? h('p', {}, s.guardian_name + (s.guardian_phone ? ' · ' : ''), s.guardian_phone ? h('a', { href: 'tel:' + s.guardian_phone }, s.guardian_phone) : null) : null,
      s.notes ? h('p', { style: 'white-space:pre-wrap' }, s.notes) : null,
      canWrite() ? h('div', { class: 'actions', style: 'margin-top:8px' }, h('button', { class: 'btn sm alt', onclick: () => studentDialog(s) }, 'Edit')) : null);
    const fees = h('div', { class: 'card' }, h('div', { class: 'row sp' }, h('h2', { style: 'margin:0' }, 'Fees'), canWrite() && s.status === 'active' ? h('button', { class: 'btn sm', onclick: () => feeDialog(id) }, 'Add fee') : null),
      r.fees.length ? r.fees.map((f) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('div', { class: 't' }, f.title), h('div', { class: 'muted small' }, money(f.paid) + ' of ' + money(f.amount) + ' · due ' + f.due_on)), feeBadge(f),
        h('div', { class: 'actions' }, canWrite() && !f.cancelled && f.paid < f.amount ? h('button', { class: 'btn sm', onclick: () => payDialog(f) }, 'Pay') : null,
          isAdmin() && !f.cancelled && f.paid === 0 ? h('button', { class: 'btn sm danger', onclick: async () => { if (!confirm('Cancel this fee? It cannot be restored.')) return; try { await api('POST', '/fees/' + f.id + '/cancel', {}); toast('Cancelled'); render(); } catch (e) { toast(e.message); } } }, 'Cancel') : null))) : h('p', { class: 'muted' }, 'No fees yet.'));
    const pays = h('div', { class: 'card' }, h('h2', {}, 'Payments'), r.payments.length ? r.payments.map((p) => h('div', { class: 'item small' }, h('div', { class: 'main' }, h('span', { class: 't' }, p.receipt_no + ' · ' + money(p.amount)), h('div', { class: 'muted' }, p.title + ' · ' + p.method + ' · ' + p.paid_on + (p.by_name ? ' · ' + p.by_name : '') + (p.voided ? ' · VOID: ' + p.void_reason : ''))),
      p.voided ? h('span', { class: 'badge bad' }, 'Void') : isAdmin() ? h('button', { class: 'btn sm danger', onclick: () => reasonDialog('Void payment', '/payments/' + p.id + '/void', 'Void payment') }, 'Void') : null)) : h('p', { class: 'muted' }, 'No payments yet.'));
    const c = r.attendance.counts, total = Object.values(c).reduce((a, b) => a + b, 0);
    const att = h('div', { class: 'card' }, h('h2', {}, 'Attendance'), total ? [h('p', {}, ['present', 'late', 'absent', 'excused'].filter((k) => c[k]).map((k) => c[k] + ' ' + k).join(' · ') + ' (' + total + ' days)'),
      r.attendance.recent.map((a) => h('div', { class: 'item small' }, h('div', { class: 'main' }, a.day + (a.note ? ' · ' + a.note : '')), h('span', { class: 'badge ' + ST[a.status][1] }, ST[a.status][0])))] : h('p', { class: 'muted' }, 'No attendance marked yet.'));
    shell('students', [h('p', {}, h('a', { href: '#/students' }, 'All students')), info, fees, pays, att]);
  }

  async function viewAttendance(cid) {
    const opts = (await classOptions(true)).filter((o) => o[0]);
    if (!opts.length) { shell('attendance', [h('h1', {}, 'Attendance'), h('div', { class: 'card' }, h('p', { class: 'muted' }, 'No classes yet. An admin can add them in Team.'))]); return; }
    cid = cid || opts[0][0];
    const cl = h('select', { 'aria-label': 'Class' }, opts.map(([v, t]) => h('option', { value: v, selected: v === cid }, t)));
    const day = h('input', { type: 'date', value: todayStr(), max: todayStr(), 'aria-label': 'Day' });
    const box = h('div', { class: 'card' });
    let marks = {};
    async function load() {
      const r = await api('GET', '/attendance?class_id=' + cl.value + '&day=' + day.value);
      marks = {}; r.roster.forEach((x) => { if (x.status) marks[x.student_id] = x.status; });
      const draw = () => box.replaceChildren(...(r.roster.length ? [
        ...r.roster.map((x) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('div', { class: 't' }, x.name), h('div', { class: 'muted small' }, x.code)),
          h('div', { class: 'seg', role: 'group', 'aria-label': x.name }, Object.keys(ST).map((k) => h('button', { type: 'button', class: 'segbtn ' + (marks[x.student_id] === k ? 'on ' + ST[k][1] : ''), disabled: !canWrite(), 'aria-pressed': marks[x.student_id] === k ? 'true' : 'false', onclick: () => { marks[x.student_id] = k; draw(); } }, ST[k][0][0]))))),
        h('p', { class: 'muted small' }, 'P present, A absent, L late, E excused'),
        canWrite() ? h('div', { class: 'row' }, h('button', { class: 'btn', onclick: async (e) => { const arr = r.roster.filter((x) => marks[x.student_id]).map((x) => ({ student_id: x.student_id, status: marks[x.student_id] })); if (!arr.length) return toast('Mark at least one student'); try { e.target.disabled = true; const res = await api('POST', '/attendance', { class_id: Number(cl.value), day: day.value, marks: arr }); toast('Saved ' + res.saved); } catch (x) { toast(x.message); } finally { e.target.disabled = false; } } }, 'Save attendance'),
          h('button', { class: 'btn alt', onclick: () => { r.roster.forEach((x) => { if (!marks[x.student_id]) marks[x.student_id] = 'present'; }); draw(); } }, 'Rest present')) : null] : [h('p', { class: 'muted' }, 'No active students in this class.')]));
      draw();
    }
    cl.addEventListener('change', () => load().catch((e) => toast(e.message))); day.addEventListener('change', () => load().catch((e) => toast(e.message)));
    shell('attendance', [h('h1', {}, 'Attendance'), h('div', { class: 'row', style: 'margin-bottom:12px' }, cl, day), box]);
    await load();
  }

  async function viewFees() {
    const sel = h('select', { 'aria-label': 'Filter' }, [['overdue', 'Overdue'], ['unpaid', 'All unpaid'], ['paid', 'Paid'], ['all', 'All']].map(([v, t]) => h('option', { value: v }, t)));
    const list = h('div', { class: 'card' });
    async function load() {
      const r = await api('GET', '/fees?today=' + todayStr() + '&filter=' + sel.value);
      list.replaceChildren(...(r.fees.length ? r.fees.map((f) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('a', { class: 't', href: '#/student/' + f.student_id }, f.student_name), h('div', { class: 'muted small' }, f.title + ' · ' + money(f.amount - f.paid) + ' left' + (f.class_name ? ' · ' + f.class_name : ''))), feeBadge(f))) : [h('p', { class: 'muted' }, 'Nothing here.')]));
    }
    sel.addEventListener('change', () => load().catch((e) => toast(e.message)));
    shell('fees', [h('h1', {}, 'Fees'), h('div', { class: 'row', style: 'margin-bottom:12px' }, sel), list]);
    await load();
  }

  function classDialog(x) {
    let dlg;
    const f = form([field('Class name', 'name', { value: x && x.name, required: true, max: 60 }), field('Teacher', 'teacher', { value: x && x.teacher, max: 80 }), x ? field('Status', 'active', { options: [['1', 'Active'], ['0', 'Closed']], value: x.active ? '1' : '0' }) : null],
      async (v) => { if (x) await api('PATCH', '/classes/' + x.id, { name: v.name, teacher: v.teacher, active: v.active === '1' }); else await api('POST', '/classes', { name: v.name, teacher: v.teacher }); dlg.close(); toast('Saved'); render(); }, 'Save', cancelBtn({ close: () => dlg.close() }));
    dlg = modal(x ? 'Edit class' : 'New class', f);
  }

  async function viewTeam() {
    const [u, a, cl] = await Promise.all([api('GET', '/users'), api('GET', '/audit'), api('GET', '/classes')]);
    const rows = u.users.map((x) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('div', { class: 't' }, x.name), h('div', { class: 'muted small' }, x.username + ' · ' + x.role)), x.active ? null : h('span', { class: 'badge bad' }, 'Disabled'), h('div', { class: 'actions' }, h('button', { class: 'btn sm alt', onclick: () => userDialog(x) }, 'Edit'))));
    const log = h('div', { class: 'card' }, h('h2', {}, 'Recent activity'), a.audit.slice(0, 40).map((e) => h('div', { class: 'item small' }, h('div', { class: 'main' }, (e.username || 'system') + ' ' + e.action + ' ' + e.entity + (e.entity_id ? ' #' + e.entity_id : ''), e.detail ? h('span', { class: 'muted' }, ' · ' + e.detail) : null), h('div', { class: 'muted' }, e.ts.slice(0, 16).replace('T', ' ')))));
    const classes = h('div', { class: 'card' }, h('div', { class: 'row sp' }, h('h2', { style: 'margin:0' }, 'Classes'), h('button', { class: 'btn sm', onclick: () => classDialog() }, 'Add class')), cl.classes.length ? cl.classes.map((c) => h('div', { class: 'item' }, h('div', { class: 'main' }, h('div', { class: 't' }, c.name), h('div', { class: 'muted small' }, (c.teacher || 'No teacher') + ' · ' + c.students + ' students')), c.active ? null : h('span', { class: 'badge' }, 'Closed'), h('button', { class: 'btn sm alt', onclick: () => classDialog(c) }, 'Edit'))) : h('p', { class: 'muted' }, 'No classes yet.'));
    shell('team', [h('div', { class: 'row sp' }, h('h1', {}, 'Team'), h('button', { class: 'btn', onclick: () => userDialog() }, 'Add user')), h('div', { class: 'card' }, rows), classes, log]);
  }
  function userDialog(x) {
    let dlg;
    const f = form([field('Name', 'name', { value: x && x.name, required: true, max: 80 }), x ? null : field('Username', 'username', { required: true, max: 40 }),
      field('Role', 'role', { options: [['staff', 'Teacher / office'], ['viewer', 'Viewer (read only)'], ['admin', 'Admin']], value: x ? x.role : 'staff' }),
      x ? field('Status', 'active', { options: [['1', 'Active'], ['0', 'Disabled']], value: x.active ? '1' : '0' }) : null,
      field(x ? 'New password (leave empty to keep)' : 'Password (8+ characters)', 'password', { type: 'password', auto: 'new-password' })],
    async (v) => {
      if (x) { const body = { name: v.name, role: v.role, active: v.active === '1' }; if (v.password) body.password = v.password; await api('PATCH', '/users/' + x.id, body); } else await api('POST', '/users', v);
      dlg.close(); toast('Saved'); render();
    }, 'Save', h('button', { class: 'btn alt', type: 'button', onclick: () => dlg.close() }, 'Close'));
    dlg = modal(x ? 'Edit user' : 'Add user', f);
  }

  function viewAccount() {
    const u = session.user;
    const pw = form([field('Current password', 'current_password', { type: 'password', auto: 'current-password' }), field('New password (8+ characters)', 'new_password', { type: 'password', auto: 'new-password' })],
      async (v) => { await api('POST', '/password', v); toast('Password changed'); pw.reset(); }, 'Change password');
    const dl = (kind) => h('button', { class: 'btn alt', onclick: async () => {
      try { const res = await api('GET', '/export/' + kind, undefined, true); const blob = await res.blob(); const a = h('a', { href: URL.createObjectURL(blob), download: 'school-' + kind + '.csv' }); document.body.append(a); a.click(); a.remove(); } catch (e) { toast(e.message); }
    } }, kind[0].toUpperCase() + kind.slice(1));
    shell('account', [h('h1', {}, 'Account'), h('div', { class: 'card' }, h('p', {}, u.name + ' · ' + u.role + ' · ' + u.username)), h('div', { class: 'card' }, h('h2', {}, 'Change password'), pw),
      h('div', { class: 'card' }, h('h2', {}, 'Export CSV'), h('div', { class: 'row' }, dl('students'), dl('fees'), dl('payments'), dl('attendance'))),
      h('button', { class: 'btn danger', onclick: () => { save(null); render(); } }, 'Sign out')]);
  }

  // ---------- router ----------
  let busy = 0;
  async function render() {
    const n = ++busy;
    document.querySelectorAll('dialog').forEach((d) => d.close());
    if (!session) return authScreen();
    const parts = (location.hash.replace(/^#\//, '') || 'dashboard').split('/');
    try {
      switch (parts[0]) {
        case 'students': await viewStudents(); break;
        case 'student': await viewStudent(parts[1]); break;
        case 'attendance': await viewAttendance(parts[1]); break;
        case 'fees': await viewFees(); break;
        case 'team': if (session.user.role !== 'admin') throw new Error('Not available for your role'); await viewTeam(); break;
        case 'account': viewAccount(); break;
        default: await viewDashboard();
      }
    } catch (e) {
      if (n !== busy || !session) return;
      shell('dashboard', [h('div', { class: 'err' }, e.message), h('a', { href: '#/dashboard' }, 'Back to today')]);
    }
  }
  window.addEventListener('hashchange', render);
  render();
})();
