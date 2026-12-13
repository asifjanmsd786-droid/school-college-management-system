import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const library = read('./libraryRoutes.ts');
const transport = read('./transportRoutes.ts');
const qr = read('./qrAttendanceRoutes.ts');
const routes = read('./routes.ts');
const studentModel = read('./models/Student.ts');
const qrScanner = read('../src/components/TeacherQrAttendanceScanner.tsx');
const teacherPortal = read('../src/components/TeacherPortal.tsx');

test('Library routes keep issue, stock and audit writes in MongoDB transactions', () => {
  assert.match(routes, /router\.use\('\/library', libraryRouter\)/);
  assert.match(library, /requireRole\(\['super_admin', 'admin'\]\)/);
  assert.match(library, /session\.withTransaction\(async \(\) =>/);
  assert.match(library, /LibraryBookModel\.findOneAndUpdate\([\s\S]*available_copies: \{ \$gt: 0 \}[\s\S]*\$inc: \{ available_copies: -1 \}[\s\S]*session/);
  assert.match(library, /LibraryLoanModel\.create\(\[[\s\S]*\], \{ session \}\)/);
  assert.match(library, /writeAudit\(\s*session/);
  assert.match(library, /LibraryLoanModel\.findOneAndUpdate\([\s\S]*status: 'Issued'[\s\S]*status: 'Returned'[\s\S]*session/);
  assert.match(library, /available_copies: 1/);
});

test('Library issue API accepts only canonical Student.record_id identifiers', () => {
  assert.match(library, /StudentModel\.findOne\(\{ record_id: studentId \}\)/);
  assert.match(library, /student_id: student\.record_id/);
  assert.doesNotMatch(library, /StudentModel\.findOne\(\{\s*\$or/);
  assert.doesNotMatch(library, /student\._id/);
});

test('Transport assignment capacity reservation and cancellation are atomic', () => {
  assert.match(routes, /router\.use\('\/transport', transportRouter\)/);
  assert.match(transport, /session\.withTransaction\(async \(\) =>/);
  assert.match(transport, /StudentModel\.findOne\(\{ record_id: studentId \}\)/);
  assert.match(transport, /student_id: student\.record_id/);
  assert.match(transport, /active_assignments_count: \{ \$lt: vehicle\.capacity \}/);
  assert.match(transport, /\$inc: \{ active_assignments_count: 1, capacity_revision: 1 \}/);
  assert.match(transport, /\$inc: \{ active_assignments_count: -1, capacity_revision: 1 \}/);
  assert.match(transport, /writeAudit\(\s*session/);
  assert.doesNotMatch(transport, /updateMany\s*\(/);
  assert.doesNotMatch(transport, /student\._id/);
});

test('QR attendance stores canonical IDs and atomically consumes token, creates attendance and audit', () => {
  assert.match(routes, /router\.use\(qrAttendanceRouter\)/);
  assert.match(qr, /createHash\('sha256'\)\.update\(rawToken\)\.digest\('hex'\)/);
  assert.match(qr, /student_id: student\.record_id/);
  assert.match(qr, /record_id: student\.record_id/);
  assert.match(qr, /QrAttendanceTokenModel\.findOneAndUpdate\([\s\S]*is_used: false[\s\S]*session/);
  assert.match(qr, /AttendanceModel\.create\(\[[\s\S]*student_id: student\.record_id[\s\S]*\], \{ session \}\)/);
  assert.match(qr, /writeAudit\(\s*session/);
  assert.match(qr, /supportsTransactions\(\)/);
  assert.doesNotMatch(qr, /student\._id/);
  assert.match(studentModel, /qr_token_revision:\s*\{/);
});


test('QR scanner displays the verified student identity returned by the check-in API', () => {
  assert.match(qr, /student_name: record\.student_name/);
  assert.match(qrScanner, /onCheckIn: \(value: string\) => Promise<AttendanceRecord>/);
  assert.match(qrScanner, /const record = await onCheckIn\(cleanValue\)/);
  assert.match(qrScanner, /setScannedRecord\(record\)/);
  assert.match(qrScanner, /\{scannedRecord\.student_name \|\| scannedRecord\.student_id\}/);
  assert.match(qrScanner, /\{scannedRecord\.class_name\}/);
  assert.match(qrScanner, /\{scannedRecord\.section\}/);
  assert.match(teacherPortal, /const handleQrAttendanceCheckin = async \(qrValue: string\): Promise<AttendanceRecord>/);
  assert.match(teacherPortal, /return result\.record/);
});

const productionAudit = read('../scripts/audit-production-indexes.ts');

test('QR token audit counts only unexpired unused tokens as active duplicates', () => {
  assert.match(productionAudit, /is_used: false, expires_at: \{ \$type: 'date', \$gt: auditStartedAt \}/);
  assert.match(productionAudit, /Expired unused QR attendance tokens \(diagnostic only\)/);
  assert.match(productionAudit, /expires_at: \{ \$type: 'date', \$lte: auditStartedAt \}/);
  assert.match(productionAudit, /Unused QR attendance tokens with missing or invalid expiry \(diagnostic only\)/);
  assert.match(productionAudit, /expires_at: \{ \$not: \{ \$type: 'date' \} \}/);
  assert.doesNotMatch(productionAudit, /label: 'Multiple unused QR attendance tokens for one student'/);
  assert.doesNotMatch(productionAudit, /deleteMany\s*\(|updateMany\s*\(|bulkWrite\s*\(|createIndex\s*\(/);
});


test('QR check-in records arrival time and atomically notifies linked parent accounts in-app', () => {
  assert.match(qr, /check_in_at: checkInAt/);
  assert.match(qr, /check_in_method: 'qr'/);
  assert.match(qr, /ParentModel\.find\(\{[\s\S]*linked_students: student\.record_id[\s\S]*\.session\(session\)/);
  assert.match(qr, /NotificationModel\.create\([\s\S]*role: 'parent'[\s\S]*\{ session \}\)/);
  assert.match(qr, /title: arrivalStatus === 'Late' \? 'Student arrived late' : 'Student arrived at school'/);
  assert.match(qr, /student\.record_id/);
  assert.match(qr, /student\.parent_user_id/);
});


test('Printed student ID card QR is signed, admin-controlled, revocable, and teacher-scannable', () => {
  const cardQr = read('./cardAttendanceQr.ts');
  assert.match(cardQr, /createHmac\('sha256'/);
  assert.match(cardQr, /timingSafeEqual/);
  assert.match(qr, /\/admin\/students\/:id\/attendance-card-qr/);
  assert.match(qr, /\/admin\/students\/:id\/attendance-card-qr\/regenerate/);
  assert.match(qr, /requireExactRole\(\['super_admin', 'admin'\]\)/);
  assert.match(qr, /card_qr_revision/);
  assert.match(qr, /verifyCardAttendanceQr\(rawValue, getJwtSecret\(\)\)/);
  assert.match(qr, /STUDENT_CARD_QR_ATTENDANCE_CHECKIN/);
  assert.match(qrScanner, /cleanValue\.startsWith\('SHW-IDCARD:'\)/);
  assert.match(studentModel, /card_qr_revision:\s*\{/);
});


test('Automatic absence scheduler uses the school cutoff, skips holidays, and parent-alerts once transactionally', () => {
  const scheduler = read('./services/attendanceAbsenceScheduler.ts');
  const policy = read('./attendanceAbsencePolicy.ts');
  assert.match(policy, /timeZone: 'Asia\/Karachi'/);
  assert.match(policy, /9 \* 60/);
  assert.match(scheduler, /category: 'Holiday'/);
  assert.match(scheduler, /AttendanceModel\.findOne\([\s\S]*student_id: student\.record_id[\s\S]*date: clock\.date/);
  assert.match(scheduler, /AttendanceModel\.create\(\[[\s\S]*status: 'Absent'[\s\S]*absence_notified_at: now[\s\S]*\], \{ session \}\)/);
  assert.match(scheduler, /absence_notified_at: \{ \$exists: false \}/);
  assert.match(scheduler, /NotificationModel\.create\(/);
  assert.match(scheduler, /NotificationModel\.create\([\s\S]*not been marked present at Shawan School & College by 9:00 AM[\s\S]*\{ session \}\)/);
  assert.match(scheduler, /AUTOMATIC_ABSENCE_MARKED/);
  assert.match(scheduler, /startAttendanceAbsenceScheduler/);
  assert.match(qr, /getArrivalAttendanceStatus\(checkInAt\)/);
  assert.match(qr, /existing\?\.status === 'Absent'/);
  assert.match(qr, /Attendance status: \$\{arrivalStatus\}/);
});
