import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { TeacherModel } from './models/Teacher.ts';
import { TimetableModel } from './models/Timetable.ts';
import { ResourceBookingModel } from './models/ResourceBooking.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_resource_bookings_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';

function token(user: { id: string; email: string; role: 'admin' | 'teacher'; name: string }) {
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
function nextSchoolWeekday() {
  for (let offset = 7; offset < 20; offset++) {
    const date = new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    const day = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Karachi', weekday: 'long' }).format(new Date(date + 'T12:00:00+05:00'));
    if (day !== 'Sunday') return { date, day };
  }
  throw new Error('Unable to select a future school weekday.');
}

before(async () => {
  if (!mongoUri) throw new Error('MONGODB_TEST_URI is required for the real MongoDB integration suite.');
  const parsed = new URL(mongoUri);
  if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.pathname.replace(/^\//, '') !== BASE_TEST_DATABASE_NAME) {
    throw new Error('Resource booking tests may only use localhost and the isolated integration-test database.');
  }
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('A dedicated 32+ character test JWT_SECRET is required.');
  parsed.pathname = '/' + TEST_DATABASE_NAME;
  await mongoose.connect(parsed.toString());
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([UserModel.init(), TeacherModel.init(), TimetableModel.init(), ResourceBookingModel.init(), AuditLogModel.init()]);
  await ResourceBookingModel.createIndexes();
  const app = express();
  app.use(express.json());
  app.use(router);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error: Error | undefined) => error ? reject(error) : resolve()));
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
});

test('real MongoDB: persistent bookings enforce timetable/resource/teacher conflicts and audit rollback', async () => {
  const admin = await UserModel.create({
    record_id: 'BOOKING-ADMIN', email: 'booking-admin@example.test', password_hash: 'integration-only',
    name: 'Booking Admin', role: 'admin', status: 'active',
  });
  const teacherUser = await UserModel.create({
    record_id: 'BOOKING-TEACHER-USER', email: 'booking-teacher@example.test', password_hash: 'integration-only',
    name: 'Booking Teacher', role: 'teacher', status: 'active', linked_id: 'BOOKING-TEACHER',
  });
  await TeacherModel.create({
    record_id: 'BOOKING-TEACHER', user_id: teacherUser.record_id, name: 'Booking Teacher',
    subject: 'Science', classes: ['Class 5'], status: 'Active',
  });
  const adminToken = token({ id: admin.record_id!, email: admin.email, role: 'admin', name: admin.name });
  const teacherToken = token({ id: teacherUser.record_id!, email: teacherUser.email, role: 'teacher', name: teacherUser.name });
  const { date, day } = nextSchoolWeekday();
  await TimetableModel.create({
    record_id: 'BOOKING-TIMETABLE-1', class_name: 'Class 5', section: 'A', subject: 'Science',
    teacher_name: 'Booking Teacher', day, start_time: '13:00', end_time: '14:00', room: 'Science Laboratory',
  });

  const denied = await request('/admin/resource-bookings', teacherToken);
  assert.equal(denied.status, 403);

  const invalidStep = await request('/admin/resource-bookings', adminToken, {
    method: 'POST', body: { resource: 'Lab', purpose: 'Test', booking_date: date, start_time: '10:05', end_time: '11:00' },
  });
  assert.equal(invalidStep.status, 400);

  const timetableConflict = await request('/admin/resource-bookings', adminToken, {
    method: 'POST', body: { resource: 'Science Laboratory', purpose: 'Practical', booking_date: date, start_time: '13:15', end_time: '13:45' },
  });
  assert.equal(timetableConflict.status, 409);

  const created = await request('/admin/resource-bookings', adminToken, {
    method: 'POST', body: {
      resource: 'Computer Laboratory', purpose: 'Programming workshop', booking_date: date,
      start_time: '10:00', end_time: '11:00', class_name: 'Class 5', teacher_id: 'BOOKING-TEACHER',
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.match(created.cacheControl, /no-store/i);
  const bookingId = created.body.booking.booking_id;

  const resourceOverlap = await request('/admin/resource-bookings', adminToken, {
    method: 'POST', body: { resource: 'Computer Laboratory', purpose: 'Second class', booking_date: date, start_time: '10:30', end_time: '11:30' },
  });
  assert.equal(resourceOverlap.status, 409);

  const teacherOverlap = await request('/admin/resource-bookings', adminToken, {
    method: 'POST', body: {
      resource: 'Auditorium', purpose: 'Teacher session', booking_date: date,
      start_time: '10:00', end_time: '10:30', teacher_id: 'BOOKING-TEACHER',
    },
  });
  assert.equal(teacherOverlap.status, 409);

  const originalAuditCreate = (AuditLogModel as any).create;
  (AuditLogModel as any).create = async () => { throw new Error('simulated resource booking audit failure'); };
  try {
    const failed = await request('/admin/resource-bookings', adminToken, {
      method: 'POST', body: { resource: 'Conference Room', purpose: 'Audit rollback', booking_date: date, start_time: '11:00', end_time: '11:30' },
    });
    assert.equal(failed.status, 500);
  } finally {
    (AuditLogModel as any).create = originalAuditCreate;
  }
  assert.equal(await ResourceBookingModel.countDocuments({ resource: 'Conference Room' }), 0);

  const cancelled = await request('/admin/resource-bookings/' + bookingId + '/cancel', adminToken, { method: 'PATCH' });
  assert.equal(cancelled.status, 200);
  const rebooked = await request('/admin/resource-bookings', adminToken, {
    method: 'POST', body: {
      resource: 'Computer Laboratory', purpose: 'Rescheduled workshop', booking_date: date,
      start_time: '10:00', end_time: '11:00', teacher_id: 'BOOKING-TEACHER',
    },
  });
  assert.equal(rebooked.status, 201, JSON.stringify(rebooked.body));

  const list = await request('/admin/resource-bookings', adminToken);
  assert.equal(list.status, 200);
  assert.match(list.cacheControl, /no-store/i);
  assert.equal(list.body.bookings.length, 2);
  assert.equal(list.body.bookings.find((row: any) => row.booking_id === bookingId)?.status, 'Cancelled');
  assert.ok(await AuditLogModel.findOne({ target_type: 'ResourceBooking', target_id: bookingId }).lean());
});
