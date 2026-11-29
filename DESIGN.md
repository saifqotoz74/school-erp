# Design note

## Shape
One Node API (`lib/app.js`, a route table with role checks) and a static single-page UI (`public/`). The database layer has two drivers with the same interface: Turso over HTTP (production) and SQLite (tests, local). `lib/schema.js` creates all tables on first run.

## Tables
| table | key columns | constraints |
|---|---|---|
| users | username, role, pw hash | username UNIQUE, role in (admin, staff, viewer) |
| classes | name, teacher, active | name UNIQUE |
| students | code, name, class_id, guardian_name, guardian_phone, status | code UNIQUE, class_id FK classes, status in (active, left) |
| fees | student_id, title, amount, paid, due_on, cancelled | student_id FK, amount > 0, paid >= 0, CHECK paid <= amount |
| payments | fee_id, amount, method, paid_on, receipt_no, voided, void_reason, user_id | fee_id FK, amount > 0, method in (cash, card, transfer) |
| attendance | student_id, day, status, note, user_id | student_id FK, UNIQUE(student_id, day), status in (present, absent, late, excused) |
| audit | ts, user_id, action, entity, entity_id, detail | append only |
| login_attempts | username, fails, locked_until | |

Relations: class 1-N students, student 1-N fees, fee 1-N payments, student 1-N attendance.
Indexes: students(class_id), fees(student_id), attendance(day), plus the unique keys.

## Rules kept in the database and the API
- Money is integer cents. No floating point.
- A payment is one guarded `UPDATE fees SET paid = paid + ? WHERE paid + ? <= amount`. If it changes no row the payment is refused. The CHECK on the table is a second wall.
- Voiding a payment marks it void and subtracts it from the fee. Payments are never deleted.
- Attendance is an upsert on (student_id, day). Dates in the future are refused. Students must belong to the class being marked.
- Students who left get no new fees. A fee with payments cannot be cancelled.
- Setup (first admin) needs `SETUP_KEY`, compared in constant time.

## API (all under /api, JSON, bearer token)
setup-status, setup, login, password | users | classes | students, students/:id, students/:id/fees | fees, fees/:id/payments, fees/:id/cancel, payments/:id/void | attendance | dashboard | audit | export/:kind

## Roles
admin: everything, including classes, users, voids, audit. staff: students, fees, payments, attendance. viewer: read only.
