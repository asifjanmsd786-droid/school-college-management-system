import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { StudentModel } from './models/Student.ts';
import { LibraryBookModel, LibraryLoanModel } from './models/Library.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `${BASE_TEST_DATABASE_NAME}_library_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';

function futureSchoolDate(days = 30) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day) + days)).toISOString().slice(0, 10);
}
let server: any;
let baseUrl = '';

function token(user: { id: string; email: string; role: 'admin' | 'super_admin' | 'teacher' | 'student' | 'parent'; name: string }) {
  return generateToken({ ...user, linked_student_ids: [] });
}

async function request(path: string, auth: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(baseUrl + path, {
    method: init.method || 'GET',
    headers: { Authorization: 'Bearer ' + auth, ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const raw = await response.text();
  let body: any = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
  return { status: response.status, body, cacheControl: response.headers.get('cache-control') || '' };
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the real MongoDB library integration suite.');
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated 32+ character test JWT_SECRET is required.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== BASE_TEST_DATABASE_NAME) {
    throw new Error('Library tests may only use localhost and the isolated integration-test database.');
  }
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  // Reset only this process-scoped disposable test database; never target the shared or production database.
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([
    UserModel.init(), StudentModel.init(), LibraryBookModel.init(), LibraryLoanModel.init(), AuditLogModel.init(),
  ]);
  await Promise.all([LibraryBookModel.createIndexes(), LibraryLoanModel.createIndexes()]);
  const app = express();
  app.use(express.json());
  app.use('/api', router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port + '/api';
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error: Error | undefined) => error ? reject(error) : resolve()));
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('real MongoDB: library authorization, catalogue, copy accounting, issue/return atomicity and audit history', async () => {
  const admin = await UserModel.create({
    record_id: 'LIBRARY-ADMIN', email: 'library-admin@example.test', password_hash: 'integration-only',
    name: 'Library Admin', role: 'admin', status: 'active',
  });
  const teacher = await UserModel.create({
    record_id: 'LIBRARY-TEACHER', email: 'library-teacher@example.test', password_hash: 'integration-only',
    name: 'Library Teacher', role: 'teacher', status: 'active',
  });
  const studentUser = await UserModel.create({
    record_id: 'LIBRARY-STUDENT-USER', email: 'library-student@example.test', password_hash: 'integration-only',
    name: 'Library Student User', role: 'student', status: 'active',
  });
  const parentUser = await UserModel.create({
    record_id: 'LIBRARY-PARENT-USER', email: 'library-parent@example.test', password_hash: 'integration-only',
    name: 'Library Parent User', role: 'parent', status: 'active',
  });
  const activeStudent = await StudentModel.create({
    record_id: 'LIB-STU-001', admission_no: 'LIB-ADM-001', roll_no: '01', full_name: 'Library Student',
    father_name: 'Parent One', gender: 'Male', class_name: 'Class 8', section: 'A', academic_status: 'Active',
  });
  const inactiveStudent = await StudentModel.create({
    record_id: 'LIB-STU-002', admission_no: 'LIB-ADM-002', roll_no: '02', full_name: 'Inactive Student',
    father_name: 'Parent Two', gender: 'Female', class_name: 'Class 8', section: 'A', academic_status: 'Inactive',
  });
  const adminToken = token({ id: admin.record_id!, email: admin.email, role: 'admin', name: admin.name });
  const teacherToken = token({ id: teacher.record_id!, email: teacher.email, role: 'teacher', name: teacher.name });
  const studentToken = token({ id: studentUser.record_id!, email: studentUser.email, role: 'student', name: studentUser.name });
  const parentToken = token({ id: parentUser.record_id!, email: parentUser.email, role: 'parent', name: parentUser.name });

  const missingAuth = await request('/library/books', '');
  assert.equal(missingAuth.status, 401, 'Library catalogue must reject unauthenticated requests.');
  const forbidden = await request('/library/books', teacherToken);
  assert.equal(forbidden.status, 403);
  assert.match(forbidden.cacheControl, /no-store/i);
  const studentForbidden = await request('/library/books', studentToken);
  assert.equal(studentForbidden.status, 403, 'Student accounts must not access administrator library endpoints.');
  const parentForbidden = await request('/library/books', parentToken);
  assert.equal(parentForbidden.status, 403, 'Parent accounts must not access administrator library endpoints.');

  const invalidFilter = await request('/library/loans?status=unexpected', adminToken);
  assert.equal(invalidFilter.status, 400, 'Unknown status filters must not silently return the full loan register.');

  const invalidBook = await request('/library/books', adminToken, {
    method: 'POST', body: { title: 'Bad', author: 'Author', category: 'General', total_copies: 1.5 },
  });
  assert.equal(invalidBook.status, 400);

  const originalAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated library audit failure'); };
  try {
    const failedBook = await request('/library/books', adminToken, {
      method: 'POST', body: { title: 'Audit Rollback Book', author: 'Test', category: 'Testing', total_copies: 1 },
    });
    assert.equal(failedBook.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  assert.equal(await LibraryBookModel.countDocuments({ title: 'Audit Rollback Book' }), 0, 'Book creation must roll back when its audit write fails.');

  const created = await request('/library/books', adminToken, {
    method: 'POST',
    body: { title: 'Science Fundamentals', author: 'A. Writer', category: 'Science', isbn: '978-TEST-001', publisher: 'School Press', shelf_location: 'A-02', total_copies: 2 },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const bookId = created.body.book_id;
  assert.equal(created.body.available_copies, 2);

  const zeroCopyEdit = await request('/library/books/' + bookId, adminToken, {
    method: 'PATCH', body: { total_copies: 0 },
  });
  assert.equal(zeroCopyEdit.status, 400, 'An active catalogue entry must always retain at least one total copy.');
  assert.match(zeroCopyEdit.body.error, /total copies/i);
  const unchangedAfterZeroCopyEdit = await LibraryBookModel.findOne({ book_id: bookId }).lean();
  assert.equal(unchangedAfterZeroCopyEdit?.total_copies, 2, 'Rejected zero-copy edits must leave stock unchanged.');

  const duplicateIsbn = await request('/library/books', adminToken, {
    method: 'POST', body: { title: 'Duplicate', author: 'Other', category: 'Science', isbn: '978-TEST-001', total_copies: 1 },
  });
  assert.equal(duplicateIsbn.status, 409);

  const secondCatalogueBook = await request('/library/books', adminToken, {
    method: 'POST', body: { title: 'Second Science Book', author: 'Another Writer', category: 'Science', total_copies: 1 },
  });
  assert.equal(secondCatalogueBook.status, 201);
  const duplicateIsbnEdit = await request('/library/books/' + secondCatalogueBook.body.book_id, adminToken, {
    method: 'PATCH', body: { isbn: '978-TEST-001' },
  });
  assert.equal(duplicateIsbnEdit.status, 409, 'Editing a book must not introduce an ISBN already used by another title.');

  const invalidDueDate = await request('/library/loans', adminToken, {
    method: 'POST', body: { book_id: bookId, student_id: activeStudent.record_id, due_date: '2026-02-31' },
  });
  assert.equal(invalidDueDate.status, 400);

  const pastDueDate = await request('/library/loans', adminToken, {
    method: 'POST', body: { book_id: bookId, student_id: activeStudent.record_id, due_date: futureSchoolDate(-1) },
  });
  assert.equal(pastDueDate.status, 400, 'A due date before the Pakistan school-local date must be rejected.');
  const stockAfterPastDueDate = await LibraryBookModel.findOne({ book_id: bookId }).lean();
  assert.equal(stockAfterPastDueDate?.available_copies, 2, 'A rejected past-due issue must not reserve a copy.');

  const inactiveIssue = await request('/library/loans', adminToken, {
    method: 'POST', body: { book_id: bookId, student_id: inactiveStudent.record_id, due_date: futureSchoolDate(30) },
  });
  assert.equal(inactiveIssue.status, 400);
  let storedBook = await LibraryBookModel.findOne({ book_id: bookId }).lean();
  assert.equal(storedBook?.available_copies, 2, 'A rejected issue must not reserve stock.');

  (AuditLogModel as any).create = async () => { throw new Error('simulated library issue audit failure'); };
  try {
    const failedIssue = await request('/library/loans', adminToken, {
      method: 'POST', body: { book_id: bookId, student_id: activeStudent.record_id, due_date: futureSchoolDate(30) },
    });
    assert.equal(failedIssue.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  storedBook = await LibraryBookModel.findOne({ book_id: bookId }).lean();
  assert.equal(storedBook?.available_copies, 2, 'Failed issue audit must roll back the stock reservation.');
  assert.equal(await LibraryLoanModel.countDocuments({ book_id: bookId }), 0, 'Failed issue audit must not leave a loan record.');

  const issue = await request('/library/loans', adminToken, {
    method: 'POST', body: { book_id: bookId, student_id: activeStudent.record_id, due_date: futureSchoolDate(30) },
  });
  assert.equal(issue.status, 201, JSON.stringify(issue.body));
  const loanId = issue.body.loan_id;
  storedBook = await LibraryBookModel.findOne({ book_id: bookId }).lean();
  assert.equal(storedBook?.available_copies, 1);

  const duplicateIssue = await request('/library/loans', adminToken, {
    method: 'POST', body: { book_id: bookId, student_id: activeStudent.record_id, due_date: futureSchoolDate(35) },
  });
  assert.equal(duplicateIssue.status, 409);
  storedBook = await LibraryBookModel.findOne({ book_id: bookId }).lean();
  assert.equal(storedBook?.available_copies, 1, 'Duplicate issue must not decrement stock.');

  const cannotReduceBelowIssued = await request('/library/books/' + bookId, adminToken, {
    method: 'PATCH', body: { total_copies: 0 },
  });
  assert.equal(cannotReduceBelowIssued.status, 400);

  const updated = await request('/library/books/' + bookId, adminToken, {
    method: 'PATCH', body: { title: 'Science Fundamentals - Revised', total_copies: 3, shelf_location: 'B-01' },
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.total_copies, 3);
  assert.equal(updated.body.available_copies, 2, 'Increasing total copies must preserve issued-copy accounting.');

  const prematureArchive = await request('/library/books/' + bookId, adminToken, { method: 'DELETE' });
  assert.equal(prematureArchive.status, 409);

  (AuditLogModel as any).create = async () => { throw new Error('simulated library return audit failure'); };
  try {
    const failedReturn = await request('/library/loans/' + loanId + '/return', adminToken, { method: 'POST' });
    assert.equal(failedReturn.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  const loanAfterFailedReturn = await LibraryLoanModel.findOne({ loan_id: loanId }).lean();
  assert.equal(loanAfterFailedReturn?.status, 'Issued', 'Failed return audit must roll back the loan state.');
  storedBook = await LibraryBookModel.findOne({ book_id: bookId }).lean();
  assert.equal(storedBook?.available_copies, 2, 'Failed return audit must not increment available stock.');

  const returnBook = await request('/library/loans/' + loanId + '/return', adminToken, { method: 'POST' });
  assert.equal(returnBook.status, 200);
  storedBook = await LibraryBookModel.findOne({ book_id: bookId }).lean();
  assert.equal(storedBook?.available_copies, 3);

  const doubleReturn = await request('/library/loans/' + loanId + '/return', adminToken, { method: 'POST' });
  assert.equal(doubleReturn.status, 404);
  storedBook = await LibraryBookModel.findOne({ book_id: bookId }).lean();
  assert.equal(storedBook?.available_copies, 3, 'A repeated return must not inflate stock.');

  const concurrentReturnBook = await request('/library/books', adminToken, {
    method: 'POST', body: { title: 'Concurrent Return Test', author: 'Test Author', category: 'Testing', total_copies: 1 },
  });
  assert.equal(concurrentReturnBook.status, 201);
  const concurrentReturnIssue = await request('/library/loans', adminToken, {
    method: 'POST', body: { book_id: concurrentReturnBook.body.book_id, student_id: activeStudent.record_id, due_date: futureSchoolDate(20) },
  });
  assert.equal(concurrentReturnIssue.status, 201, JSON.stringify(concurrentReturnIssue.body));
  const concurrentReturns = await Promise.all([
    request('/library/loans/' + concurrentReturnIssue.body.loan_id + '/return', adminToken, { method: 'POST' }),
    request('/library/loans/' + concurrentReturnIssue.body.loan_id + '/return', adminToken, { method: 'POST' }),
  ]);
  assert.deepEqual(concurrentReturns.map(result => result.status).sort(), [200, 404], 'Two concurrent returns must commit exactly once.');
  const concurrentReturnStock = await LibraryBookModel.findOne({ book_id: concurrentReturnBook.body.book_id }).lean();
  assert.equal(concurrentReturnStock?.available_copies, 1, 'Concurrent returns must not inflate available stock.');
  assert.equal(await AuditLogModel.countDocuments({ target_id: concurrentReturnIssue.body.loan_id, action: 'LIBRARY_BOOK_RETURNED' }), 1, 'Concurrent returns must produce exactly one return audit event.');

  const archived = await request('/library/books/' + bookId, adminToken, { method: 'DELETE' });
  assert.equal(archived.status, 200);
  const activeBooks = await request('/library/books', adminToken);
  assert.equal(activeBooks.status, 200);
  assert.equal(activeBooks.body.some((book: any) => book.book_id === bookId), false);
  const history = await request('/library/loans', adminToken);
  assert.equal(history.status, 200);
  assert.ok(history.body.some((loan: any) => loan.loan_id === loanId && loan.status === 'Returned'));
  const returnedFilter = await request('/library/loans?status=Returned', adminToken);
  assert.ok(returnedFilter.body.some((loan: any) => loan.loan_id === loanId), 'Returned filter must include completed loans.');
  const issuedFilter = await request('/library/loans?status=Issued', adminToken);
  assert.equal(issuedFilter.body.some((loan: any) => loan.loan_id === loanId), false, 'Issued filter must not include returned loans.');

  const secondActiveStudent = await StudentModel.create({
    record_id: 'LIB-STU-003', admission_no: 'LIB-ADM-003', roll_no: '03', full_name: 'Second Active Student',
    father_name: 'Parent Three', gender: 'Male', class_name: 'Class 8', section: 'A', academic_status: 'Active',
  });
  const oneCopyBook = await request('/library/books', adminToken, {
    method: 'POST', body: { title: 'Single Copy Reference', author: 'Test Author', category: 'Reference', total_copies: 1 },
  });
  assert.equal(oneCopyBook.status, 201);
  const simultaneousIssues = await Promise.all([
    request('/library/loans', adminToken, { method: 'POST', body: { book_id: oneCopyBook.body.book_id, student_id: activeStudent.record_id, due_date: futureSchoolDate(30) } }),
    request('/library/loans', adminToken, { method: 'POST', body: { book_id: oneCopyBook.body.book_id, student_id: secondActiveStudent.record_id, due_date: futureSchoolDate(30) } }),
  ]);
  assert.deepEqual(simultaneousIssues.map(result => result.status).sort(), [201, 409], 'Concurrent issues must not oversubscribe the final available copy.');
  const oneCopyStored = await LibraryBookModel.findOne({ book_id: oneCopyBook.body.book_id }).lean();
  assert.equal(oneCopyStored?.available_copies, 0);
  assert.equal(await LibraryLoanModel.countDocuments({ book_id: oneCopyBook.body.book_id, status: 'Issued' }), 1);
  const concurrentLoanId = simultaneousIssues.find(result => result.status === 201)?.body.loan_id;
  assert.ok(concurrentLoanId, 'Exactly one concurrent issue must produce a loan ID.');
  await LibraryLoanModel.updateOne({ loan_id: concurrentLoanId }, { $set: { due_date: futureSchoolDate(-1) } });
  const overdueFilter = await request('/library/loans?status=Overdue', adminToken);
  assert.ok(overdueFilter.body.some((loan: any) => loan.loan_id === concurrentLoanId), 'Overdue filter must include an issued loan whose due date has passed in Pakistan.');
  const currentIssuedFilter = await request('/library/loans?status=Issued', adminToken);
  assert.equal(currentIssuedFilter.body.some((loan: any) => loan.loan_id === concurrentLoanId), false, 'Issued filter must exclude overdue loans.');

  const audits = await AuditLogModel.find({ target_type: { $in: ['LibraryBook', 'LibraryLoan'] } }).lean();
  assert.ok(audits.some(row => row.action === 'LIBRARY_BOOK_CREATED'));
  assert.ok(audits.some(row => row.action === 'LIBRARY_BOOK_ISSUED'));
  assert.ok(audits.some(row => row.action === 'LIBRARY_BOOK_RETURNED'));
  assert.ok(audits.some(row => row.action === 'LIBRARY_BOOK_ARCHIVED'));
});
