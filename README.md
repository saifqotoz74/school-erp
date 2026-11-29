# School Desk

A school office system: students, classes, fees and payments, daily attendance. Built for a small or mid-size school with a few staff using it at once, on a phone or a desk.

## What it does
- Real backend (Node, no dependencies) and a real database (Turso/libSQL in production, SQLite for tests and local use).
- Login with roles: admin, staff (teacher or office) and viewer (read only). Several users at once. Lockout after 5 wrong passwords.
- Students with class, guardian and phone, status active or left. Search and filters.
- Fees per student (tuition, bus, books). Payments in cash, card or transfer with receipt numbers. Two cashiers cannot overpay the same fee. Admin can void a payment with a reason, or cancel an unpaid fee.
- Daily attendance per class: present, absent, late, excused. Saved again the same day replaces the earlier mark.
- Today screen: students, fees owed, overdue, collected this month, attendance today, classes not finished.
- Audit trail (admin) and CSV export of students, fees, payments and attendance.
- Works on phone screens (checked at 390x844, no horizontal scroll).

## Run
```
npm test            # API tests on in-memory SQLite
node server.js      # local, SQLite file dev.db
```
Production: set `TURSO_URL`, `TURSO_TOKEN`, `SESSION_SECRET` and `SETUP_KEY`, deploy on Vercel. The first account needs the setup key, so a stranger cannot claim admin.

Design and schema are in [DESIGN.md](DESIGN.md).

## Limits
- One school, one currency, no academic years or grades/report cards yet.
- No printing layout for receipts and no SMS to guardians.
- Times are stored in UTC.
