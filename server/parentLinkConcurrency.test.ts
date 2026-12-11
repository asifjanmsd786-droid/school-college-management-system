import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildStudentParentClaimFilter } from './parentAccess.ts';
import { isClassAssignedToTeacher, normalizeClassAccessLabel } from './classAccess.ts';
import { isTeacherSubjectAssigned, isTeacherAssignedToClassSection } from './teacherHomeworkAccess.ts';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
const envConfig = readFileSync(new URL('./config/env.ts', import.meta.url), 'utf8');
const authConfig = readFileSync(new URL('./auth.ts', import.meta.url), 'utf8');
const aiServiceConfig = readFileSync(new URL('./services/aiAssistantService.ts', import.meta.url), 'utf8');
const adminAiUi = readFileSync(new URL('../src/components/AdminAiAssistant.tsx', import.meta.url), 'utf8');

test('parent claim filter permits only unclaimed or same-owner student records', () => {
  assert.deepEqual(buildStudentParentClaimFilter('student-mongo-id', 'parent-record-id', 'parent-mongo-id'), {
    _id: 'student-mongo-id',
    parent_user_id: { $in: [null, '', 'parent-record-id', 'parent-mongo-id'] },
  });
  assert.deepEqual(buildStudentParentClaimFilter('student-mongo-id', 'parent-record-id', 'parent-record-id'), {
    _id: 'student-mongo-id',
    parent_user_id: { $in: [null, '', 'parent-record-id'] },
  });
  assert.deepEqual(buildStudentParentClaimFilter('', '', ''), { _id: null });
});

test('both parent linking endpoints use one atomic conditional ownership update', () => {
  const helperStart = routes.indexOf('async function claimStudentForParent');
  const helperEnd = routes.indexOf("// Parent link student endpoint", helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const helper = routes.slice(helperStart, helperEnd);
  assert.match(helper, /StudentModel\.findOneAndUpdate\(/);
  assert.match(helper, /buildStudentParentClaimFilter\(studentDoc\._id, canonicalUserId, mongoUserId\)/);
  assert.match(helper, /\$set: \{ parent_user_id: canonicalUserId \}/);

  const firstStart = routes.indexOf("router.post('/parents/link-student'");
  const secondStart = routes.indexOf("router.post('/parents/confirm-link-child'");
  const unlinkStart = routes.indexOf("router.post('/parents/unlink-child'");
  assert.ok(firstStart >= 0 && secondStart > firstStart && unlinkStart > secondStart);
  const firstFlow = routes.slice(firstStart, secondStart);
  const secondFlow = routes.slice(secondStart, unlinkStart);
  assert.match(firstFlow, /claimStudentForParent\(currentStudentDoc, canonicalUserId, userDoc\._id\.toString\(\), session\)/);
  assert.match(secondFlow, /claimStudentForParent\(currentStudentDoc, canonicalUserId, userDoc\._id\.toString\(\), session\)/);
  assert.match(firstFlow, /\$addToSet: \{ linked_student_ids: canonicalStudentId \}/);
  assert.match(secondFlow, /\$addToSet: \{ linked_student_ids: canonicalStudentId \}/);
  assert.doesNotMatch(firstFlow, /studentDoc\.save\(\)/);
  assert.doesNotMatch(secondFlow, /studentDoc\.save\(\)/);

  const unlinkEnd = routes.indexOf('// Parent directory & profile CRUD', unlinkStart);
  const unlinkFlow = routes.slice(unlinkStart, unlinkEnd);
  assert.match(unlinkFlow, /StudentModel\.updateOne\([\s\S]*parent_user_id: \{ \$in:/);
  assert.doesNotMatch(unlinkFlow, /studentDoc\.save\(\)/);
});

test('parent payment history is limited to currently linked children', () => {
  const start = routes.indexOf("router.get('/parent/payments/history'");
  const end = routes.indexOf('// 5. Admin Payments Management', start);
  assert.ok(start >= 0 && end > start);
  const historyRoute = routes.slice(start, end);
  assert.match(historyRoute, /query = \{ student_id: \{ \$in: Array\.from\(linked\) \} \}/);
  assert.doesNotMatch(historyRoute, /\{\s*parent_user_id\s*:/);
  assert.match(historyRoute, /status\(403\)/);
  assert.doesNotMatch(historyRoute, /query = \{\s*\}/);
});

test('development env loader never reads other processes environment variables', () => {
  assert.doesNotMatch(envConfig, /\/proc/);
  assert.doesNotMatch(envConfig, /readFileSync/);
  assert.doesNotMatch(envConfig, /process\.env\.(MONGODB_URI|JWT_SECRET)\s*=/);
});

test('online gateway requests cannot be marked paid without provider verification', () => {
  const start = routes.indexOf('if (isOnlineGateway) {');
  assert.ok(start >= 0);
  const guard = routes.slice(start, start + 500);
  assert.match(guard, /status\(503\)/);
  assert.match(guard, /verified payment gateway integration/);
  assert.doesNotMatch(guard, /FeePaymentModel\.create/);
});

test('parent payment initiation is restricted to parent and student roles', () => {
  const start = routes.indexOf("router.post('/parent/payments/initiate'");
  const end = routes.indexOf("// 4. Parent Payment History", start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /requireRole\(\['parent', 'student'\]\)/);
});

test('manual payment approval is locked and checks the exact voucher balance before marking paid', () => {
  const start = routes.indexOf("router.post('/admin/payments/:id/approve'");
  const end = routes.indexOf("// 7. Admin Reject Manual Payment", start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /status: 'Pending Verification', verification_status: 'Pending'/);
  assert.match(route, /\$set: \{ status: 'Processing' \}/);
  assert.match(route, /pending_amount: currentPending, paid_amount: currentPaid/);
  assert.ok(route.indexOf('FeeModel.findOneAndUpdate') < route.indexOf("status: 'Paid',"));
  assert.match(route, /status: 'Pending Verification'/);
});

test('fee payment initiation verifies the voucher belongs to the authorized student', () => {
  const start = routes.indexOf("router.post('/parent/payments/initiate'");
  const end = routes.indexOf("// 4. Parent Payment History", start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /authorizedStudentAliases\.has\(String\(feeDoc\.student_id/);
  assert.match(route, /This fee voucher does not belong to the selected student/);
});

test('fee summary is not accessible to teacher or other unsupported roles', () => {
  assert.match(
    routes,
    /router\.get\('\/parent\/fees\/summary', authenticateToken, requireRole\(\['parent', 'student', 'super_admin', 'admin'\]\)/
  );
});

test('payment rejection is an atomic one-time transition before notifications are sent', () => {
  const start = routes.indexOf("router.post('/admin/payments/:id/reject'");
  const end = routes.indexOf("// 8. Admin Payment & SMS Configuration", start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /status: 'Pending Verification', verification_status: 'Pending'/);
  assert.match(route, /status: 'Rejected'/);
  assert.match(route, /findOneAndUpdate\(/);
  assert.doesNotMatch(route, /paymentDoc\.save\(\)/);
});

test('private notifications are scoped to their user and admin broadcasts stay admin-only', () => {
  const helperStart = routes.indexOf('function buildNotificationVisibilityFilter');
  const routeStart = routes.indexOf("router.get('/notifications'");
  const routeEnd = routes.indexOf('// ==========================================\n// 15. USER MANAGEMENT', routeStart);
  assert.ok(helperStart >= 0 && routeStart > helperStart && routeEnd > routeStart);
  const notificationCode = routes.slice(helperStart, routeEnd);
  assert.match(notificationCode, /\{ user_id: \{ \$in: allowedUserIds \} \}/);
  assert.match(notificationCode, /\{ role: 'all', title: \{ \$not: \/SEND_SMS_ABSENT\/i \} \}/);
  assert.match(notificationCode, /userRole === 'super_admin' \|\| userRole === 'admin'/);
  assert.doesNotMatch(notificationCode, /\{ role: userRole \}/);
  assert.match(notificationCode, /findOneAndUpdate\([\s\S]*buildNotificationVisibilityFilter/);
  assert.match(notificationCode, /buildNotificationVisibilityFilter\(userRole, allowedUserIds\)/);
});

test('notification read and mark-all-read use the same private visibility filter', () => {
  const start = routes.indexOf("router.get('/notifications'");
  const end = routes.indexOf('// ==========================================\n// 15. USER MANAGEMENT', start);
  const code = routes.slice(start, end);
  assert.equal((code.match(/buildNotificationVisibilityFilter\(userRole, allowedUserIds\)/g) || []).length, 4);
  assert.match(code, /read: false,[\s\S]*buildNotificationVisibilityFilter\(userRole, allowedUserIds\)/);
});

test('authenticated requests resolve current user state rather than trusting stale token role or links', () => {
  const authStart = authConfig.indexOf('export async function authenticateToken');
  const authEnd = authConfig.indexOf('export async function authenticateOptionalToken', authStart);
  assert.ok(authStart >= 0 && authEnd > authStart);
  const authRoute = authConfig.slice(authStart, authEnd);
  assert.match(authRoute, /resolveLiveUserFromDecoded\(decoded\)/);
  assert.match(authRoute, /role: liveUser\.role/);
  assert.match(authRoute, /linked_student_ids: Array\.isArray\(liveUser\.linked_student_ids\)/);
  assert.match(authRoute, /isTokenRevokedAsync\(token\)/);
});

test('unlink removes all known child aliases from user and parent relationship records', () => {
  const start = routes.indexOf("router.post('/parents/unlink-child'");
  const end = routes.indexOf('// Parent directory & profile CRUD', start);
  assert.ok(start >= 0 && end > start);
  const unlink = routes.slice(start, end);
  assert.match(unlink, /\$pull: \{ linked_student_ids: \{ \$in: Array\.from\(idsToPull\) \} \}/);
  assert.match(unlink, /parent_user_id: \{ \$in:/);
  assert.match(unlink, /ParentModel\.updateMany\([\s\S]*\$pull: \{ linked_students: \{ \$in: Array\.from\(idsToPull\) \} \}/);
  assert.match(unlink, /doesMongoSupportTransactions\(\)/);
  assert.match(unlink, /session\.withTransaction\(async \(\) =>/);
  assert.match(unlink, /StudentModel\.updateOne\([\s\S]*parent_user_id: \{ \$in:/);
  assert.match(unlink, /if \(unlinkResult\.matchedCount !== 1\) return/);
  assert.ok(unlink.indexOf('StudentModel.updateOne') < unlink.indexOf('UserModel.updateOne'));
  assert.match(unlink, /recordMongoAudit\([\s\S]*session/);
  assert.match(unlink, /ownershipConfirmed\)[\s\S]*status\(409\)/);
});

test('parent document downloads require a current child link even when parent uploaded the file', () => {
  const start = routes.indexOf("router.get('/documents/:filename'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /const isStudentScopedDocument = Boolean\(docMeta\.student_id\)/);
  assert.match(route, /user\.role === 'parent'[\s\S]*getLinkedStudentIdsForParent\(user\)[\s\S]*linkedSet\.has\(docMeta\.student_id\)/);
  assert.match(route, /else if \(!authorized\) \{[\s\S]*docMeta\.uploaded_by_user_id === user\.id/);
  assert.ok(route.indexOf('getLinkedStudentIdsForParent(user)') < route.indexOf('docMeta.uploaded_by_user_id === user.id'));
});

test('teacher class access uses exact normalized labels and prevents substring escalation', () => {
  assert.equal(isClassAssignedToTeacher(['1'], '1'), true);
  assert.equal(isClassAssignedToTeacher(['Class 1'], '1'), true);
  assert.equal(isClassAssignedToTeacher(['Grade 1'], 'Class 1'), true);
  assert.equal(isClassAssignedToTeacher(['1'], '10'), false);
  assert.equal(isClassAssignedToTeacher(['Class 10'], 'Class 1'), false);
  assert.equal(isClassAssignedToTeacher(['Grade 11'], 'Grade 1'), false);
  assert.equal(isClassAssignedToTeacher(['Class 1-A'], 'Class 1'), false);
  assert.equal(isClassAssignedToTeacher(['Class 1'], ''), false);
  assert.equal(normalizeClassAccessLabel('  GRADE   10 '), '10');
});

test('all teacher data-scope routes use the shared exact class access helper', () => {
  assert.match(routes, /import \{ isClassAssignedToTeacher, normalizeClassAccessLabel \} from '\.\/classAccess\.ts'/);
  assert.doesNotMatch(routes, /target\.includes\(c\) \|\| c\.includes\(target\)/);
});

test('teacher dashboard unread count cannot aggregate every teacher private notification', () => {
  const start = routes.indexOf("router.get('/teacher/dashboard'");
  const end = routes.indexOf('// 20.2 Teacher Profile', start);
  assert.ok(start >= 0 && end > start);
  const dashboard = routes.slice(start, end);
  assert.match(dashboard, /resolveNotificationAllowedUserIds\(req\.user!\)/);
  assert.match(dashboard, /buildNotificationVisibilityFilter\(req\.user!\.role, allowedNotificationUserIds\)/);
  assert.doesNotMatch(dashboard, /\{ role: 'teacher' \}/);
});

test('teacher homework creation is restricted to the authenticated teacher assignment scope', () => {
  const start = routes.indexOf("router.post('/teacher/homework'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /canAssignTeacherHomework\(/);
  assert.match(route, /Homework must match your assigned class, section, and subject/);
  assert.match(route, /teacher_id: teacher\.id/);
});

test('teacher subject scope uses exact subject names and supports explicit compound subjects', () => {
  assert.equal(isTeacherSubjectAssigned('Mathematics', [], 'Mathematics'), true);
  assert.equal(isTeacherSubjectAssigned('Mathematics & Science', [], 'Science'), true);
  assert.equal(isTeacherSubjectAssigned('English, Urdu', [], 'Urdu'), true);
  assert.equal(isTeacherSubjectAssigned('Computer Science', ['Physics'], 'Physics'), true);
  assert.equal(isTeacherSubjectAssigned('Mathematics', [], 'Math'), false);
  assert.equal(isTeacherSubjectAssigned('Physics', [], 'Physical Education'), false);
  assert.equal(isTeacherSubjectAssigned('', [], 'Mathematics'), false);
});

test('teacher section scope denies access to other sections when explicit assignments exist', () => {
  const teacherClasses = ['Class 1'];
  const assignments = [{ class_name: 'Class 1', section: 'A', subject: 'Mathematics' }];
  assert.equal(isTeacherAssignedToClassSection(teacherClasses, assignments, '1', 'A'), true);
  assert.equal(isTeacherAssignedToClassSection(teacherClasses, assignments, 'Class 1', 'Section A'), true);
  assert.equal(isTeacherAssignedToClassSection(teacherClasses, assignments, 'Class 1', 'B'), false);
  assert.equal(isTeacherAssignedToClassSection(teacherClasses, assignments, 'Class 10', 'A'), false);
});

test('legacy class-level teacher assignment remains compatible when no section assignments exist', () => {
  assert.equal(isTeacherAssignedToClassSection(['Grade 2'], [], '2', 'B'), true);
  assert.equal(isTeacherAssignedToClassSection(['Grade 2'], [{ class_name: 'Grade 2', section: '', subject: 'Math' }], '2', 'B'), true);
  assert.equal(isTeacherAssignedToClassSection(['Grade 2'], [], '3', 'B'), false);
});

test('teacher portal read and write routes enforce section-level assignment checks', () => {
  const routeChecks = [
    { marker: "router.get('/teacher/students'", pattern: /isTeacherAssignedToClassSection/ },
    { marker: "router.get('/teacher/attendance'", pattern: /isTeacherAssignedToClassSection/ },
    { marker: "router.get('/teacher/results'", pattern: /toTeacherScopedResultDto/ },
    { marker: "router.post('/teacher/attendance'", pattern: /isTeacherAssignedToClassSection/ },
    { marker: "router.post('/teacher/results'", pattern: /canAssignTeacherHomework|isTeacherAssignedToClassSectionAndSubject/ },
    { marker: "router.get('/teacher/dashboard'", pattern: /getTimetableForTeacher/ },
  ];
  for (const { marker, pattern } of routeChecks) {
    const start = routes.indexOf(marker);
    const end = routes.indexOf('\n});', start) + 4;
    assert.ok(start >= 0 && end > start, marker);
    assert.match(routes.slice(start, end), pattern);
  }
});

test('teacher class overview only counts and lists assigned sections', () => {
  const start = routes.indexOf("router.get('/teacher/classes'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /getTeacherAssignmentScopes\(teacherIds\)/);
  assert.match(route, /studentsInClass[\s\S]*isTeacherAssignedToClassSection/);
  assert.match(route, /mongoSections[\s\S]*isTeacherAssignedToClassSection/);
  assert.match(route, /todayAttendanceMarked[\s\S]*isTeacherAssignedToClassSection/);
});

test('teacher timetable uses exact owner matching rather than partial name matching', () => {
  const start = routes.indexOf("router.get('/teacher/timetable'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /getTimetableForTeacher\(ttDocs, teacher, assignmentScopes\)/);
  const helperStart = routes.indexOf('async function getTimetableForTeacher');
  const helperEnd = routes.indexOf('\n}', helperStart) + 2;
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const helper = routes.slice(helperStart, helperEnd);
  assert.match(helper, /owner === teacher\.id/);
  assert.match(helper, /isTeacherAssignedToClassSectionAndSubject/);
  assert.doesNotMatch(helper, /\.includes\(teacher\.name/);
});

test('teacher AI query scopes student, attendance, and result data to assigned sections', () => {
  const start = routes.indexOf("router.post('/teacher/ai/query'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /getTeacherAssignmentScopes\(teacherIds\)/);
  assert.match(route, /const teacherScopeClauses = assignedClassNames\.flatMap/);
  assert.match(route, /const teacherScopeFilter = teacherScopeClauses\.length/);
  assert.match(route, /StudentModel\.find\(teacherScopeFilter\)/);
  assert.match(route, /AttendanceModel\.find\(teacherScopeFilter\)/);
  assert.match(route, /ResultModel\.find\(teacherScopeFilter\)/);
  assert.match(route, /TimetableModel\.find\(\{[\s\S]*teacher_name:[\s\S]*escapeRegexLiteral\(teacher\.name\)/);
  assert.doesNotMatch(route, /TimetableModel\.find\(\)/);
  assert.doesNotMatch(route, /StudentModel\.find\(\)\.lean\(\)/);
  assert.match(route, /const promptTokens: string\[\] = lower\.match\(\/\[a-z0-9\]\+\/g\)/);
  assert.match(route, /const containsStudentName = \(student: StudentDto\)/);
  assert.doesNotMatch(route, /lower\.includes\(s\.full_name\.toLowerCase\(\)\)/);
});

test('admin AI clearly records alert drafts without claiming SMS delivery', () => {
  const actionStart = aiServiceConfig.indexOf('async executeConfirmedAction(');
  const actionEnd = aiServiceConfig.indexOf('\n  },', actionStart);
  assert.ok(actionStart >= 0 && actionEnd > actionStart);
  const action = aiServiceConfig.slice(actionStart, actionEnd);
  assert.match(action, /smsDispatched: false/);
  assert.match(action, /No SMS was sent/);
  assert.match(action, /AI_ACTION_RECORDED_/);
  assert.doesNotMatch(adminAiUi, /Action Executed & Verified/);
  assert.match(adminAiUi, /SMS dispatched:/);
  assert.match(adminAiUi, /res\.recordedCount/);
});

test('teacher AI confirmed actions revalidate live section and subject assignments', () => {
  const start = routes.indexOf("router.post('/teacher/ai/execute-action'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /isTeacherAssignedToClassSection/);
  assert.match(route, /isTeacherSubjectAssigned/);
  assert.match(route, /Student is outside your assigned class and section/);
  assert.match(route, /Subject is outside your teaching assignment/);
});

test('teacher homework read and delete routes revalidate current assignment scope', () => {
  const readStart = routes.indexOf("router.get('/teacher/homework'");
  const readEnd = routes.indexOf('\n});', readStart) + 4;
  assert.ok(readStart >= 0 && readEnd > readStart);
  const readRoute = routes.slice(readStart, readEnd);
  assert.match(readRoute, /getTeacherAssignmentScopes\(teacherIds\)/);
  assert.match(readRoute, /authorizedDocs = docs\.filter[\s\S]*isTeacherAssignedToClassSectionAndSubject/);

  const deleteStart = routes.indexOf("router.delete('/teacher/homework/:id'");
  const deleteEnd = routes.indexOf('\n});', deleteStart) + 4;
  assert.ok(deleteStart >= 0 && deleteEnd > deleteStart);
  const deleteRoute = routes.slice(deleteStart, deleteEnd);
  assert.match(deleteRoute, /ownedHomework = await HomeworkModel\.findOne/);
  assert.match(deleteRoute, /canAssignTeacherHomework\(/);
  assert.match(deleteRoute, /findOneAndDelete\([\s\S]*ownedHomework\._id/);
});

test('student list endpoint restricts teachers to assigned sections and known roles', () => {
  const start = routes.indexOf("router.get('/students'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /requireRole\(\['super_admin', 'admin', 'teacher', 'parent', 'student'\]\)/);
  assert.match(route, /getTeacherAssignmentScopes\(teacherIds\)/);
  assert.match(route, /result = result\.filter\(student => isTeacherAssignedToClassSection/);
});

test('student dossier enforces active parent link and teacher section scope', () => {
  const start = routes.indexOf("router.get('/students/:id'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /requireRole\(\['super_admin', 'admin', 'teacher', 'parent', 'student'\]\)/);
  assert.match(route, /linkedSet\.has\(student\.admission_no\)/);
  assert.doesNotMatch(route, /student\.parent_user_id === req\.user\?\.id/);
  assert.match(route, /isTeacherAssignedToClassSection/);
});

test('student attendance endpoint restricts teacher access to assigned sections and known roles', () => {
  const start = routes.indexOf("router.get('/attendance/student/:studentId'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /requireRole\(\['super_admin', 'admin', 'teacher', 'parent', 'student'\]\)/);
  assert.match(route, /isTeacherAssignedToClassSection/);
});

test('attendance list endpoint limits teacher records to assigned class sections', () => {
  const start = routes.indexOf("router.get('/attendance'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /requireRole\(\['super_admin', 'admin', 'teacher', 'parent', 'student'\]\)/);
  assert.match(route, /getTeacherAssignmentScopes\(teacherIds\)/);
  assert.match(route, /filter\(a => isTeacherAssignedToClassSection/);
});

test('results list endpoint limits teacher records to assigned class sections', () => {
  const start = routes.indexOf("router.get('/results'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /requireRole\(\['super_admin', 'admin', 'teacher', 'parent', 'student'\]\)/);
  assert.match(route, /getTeacherAssignmentScopes\(teacherIds\)/);
  assert.match(route, /toTeacherScopedResultDto\(row, teacher, assignmentScopes\)/);
  assert.match(route, /filter\(\(row\): row is ReturnType<typeof toResultDto> => row !== null\)/);
  const scopedStart = routes.indexOf('function toTeacherScopedResultDto');
  const scopedEnd = routes.indexOf('\n}', scopedStart) + 2;
  assert.ok(scopedStart >= 0 && scopedEnd > scopedStart);
  assert.match(routes.slice(scopedStart, scopedEnd), /isTeacherAssignedToClassSectionAndSubject/);
});

test('fee list endpoint rejects roles outside the declared school roles', () => {
  const start = routes.indexOf("router.get('/fees'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /requireRole\(\['super_admin', 'admin', 'teacher', 'parent', 'student'\]\)/);
  assert.match(route, /Teachers do not have access to fee records/);
});

test('admin parent linking uses the same atomic one-owner claim as parent self-service', () => {
  const start = routes.indexOf("router.post('/admin/parent-links/link'");
  const end = routes.indexOf("// 6. Admin Unlink Student from Parent", start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.ok(route.includes('currentStudent, canonicalParentId, currentParent._id.toString(), session'));
  assert.match(route, /already linked to another parent account/);
  assert.doesNotMatch(route, /studentDoc\.parent_user_id\s*=\s*canonicalParentId/);
});

test('parent child discovery queries only unclaimed students or records owned by the current parent', () => {
  const routeStart = routes.indexOf("router.post('/parents/find-child'");
  const routeEnd = routes.indexOf("// 2. Confirm & Link Verified Child", routeStart);
  assert.ok(routeStart >= 0 && routeEnd > routeStart);
  const route = routes.slice(routeStart, routeEnd);
  assert.match(route, /parent_user_id:\s*\{\s*\$in:\s*\[null,\s*'',\s*\.\.\.currentOwnerIds\]\s*\}/);
  assert.doesNotMatch(route, /StudentModel\.find\(\)\.lean\(\)/);
});

test('public parent signup atomically creates account and child claim with its audit', () => {
  const start = routes.indexOf("router.post('/auth/register-parent'");
  const end = routes.indexOf("// Teacher self-signup", start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /doesMongoSupportTransactions\(\)/);
  assert.match(route, /session\.withTransaction\(async \(\) =>/);
  assert.match(route, /UserModel\.create\(\[[\s\S]*role: 'parent'[\s\S]*\]\s*,\s*\{ session \}\)/);
  assert.match(route, /claimStudentForParent\([\s\S]*session\s*\)/);
  assert.match(route, /ParentModel\.create\([\s\S]*\{ session \}\)/);
  assert.match(route, /recordMongoAudit\([\s\S]*session\s*\)/);
  assert.match(route, /PARENT_STUDENT_ALREADY_LINKED/);
  assert.match(route, /status\(409\)/);
  assert.doesNotMatch(route, /UserModel\.deleteOne\(/);
});

test('public teacher directory excludes private identity and contact fields', () => {
  const start = routes.indexOf("router.get('/teachers'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /const publicTeachers = teachers\.map\(t => \(\{/);
  assert.doesNotMatch(route, /\.\.\.t/);
  for (const privateField of ['user_id', 'father_name', 'cnic', 'contact_no', 'email', 'joining_date']) {
    assert.doesNotMatch(route, new RegExp('\\b' + privateField + '\\s*:'));
  }
  assert.match(route, /name: t\.name/);
  assert.match(route, /qualification: t\.qualification/);
  assert.match(route, /subject: t\.subject/);
});

test('full teacher profile endpoint is limited to admins and the teacher role', () => {
  const start = routes.indexOf("router.get('/teachers/:id'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /requireRole\(\['super_admin', 'admin', 'teacher'\]\)/);
  assert.match(route, /You may only view your own teacher profile/);
  assert.match(route, /Personnel staff profiles are restricted/);
});

test('teacher dashboard timetable uses linked teacher identity and assignment scope', () => {
  const start = routes.indexOf("router.get('/teacher/dashboard'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /getTimetableForTeacher\(allTtDocs, teacher, assignments\)/);
  const helperStart = routes.indexOf('async function getTimetableForTeacher');
  const helperEnd = routes.indexOf('\n}', helperStart) + 2;
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const helper = routes.slice(helperStart, helperEnd);
  assert.match(helper, /owner === teacher\.id/);
  assert.match(helper, /isTeacherAssignedToClassSectionAndSubject/);
  assert.doesNotMatch(helper, /teacher_name\.toLowerCase\(\)\.includes/);
});


test('admin parent unlink is atomic and cannot clear a child claimed by another parent', () => {
  const start = routes.indexOf("router.post('/admin/parent-links/unlink'");
  const end = routes.indexOf("router.get('/auth/me'", start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /doesMongoSupportTransactions\(\)/);
  assert.match(route, /mongoose\.startSession\(\)/);
  assert.match(route, /session\.withTransaction\(async \(\) =>/);
  assert.match(route, /UserModel\.findOne\([\s\S]*role: 'parent'[\s\S]*\.session\(session\)/);
  assert.match(route, /currentParent\.save\(\{ session \}\)/);
  assert.match(route, /StudentModel\.updateOne\([\s\S]*parent_user_id:[\s\S]*canonicalParentId[\s\S]*\{ session \}/);
  assert.match(route, /ParentModel\.updateMany\([\s\S]*\{ session \}\s*\)/);
  assert.match(route, /recordMongoAudit\([\s\S]*session\s*\)/);
  assert.match(route, /finally \{[\s\S]*await session\.endSession\(\)/);
  assert.match(route, /status\(503\)[\s\S]*transaction support/);
  assert.doesNotMatch(route, /studentDoc\.parent_user_id\s*=\s*''/);
  assert.doesNotMatch(route, /await parentUser\.save\(\)/);
});


test('parent self-service linking commits child claim, account aliases, legacy link, and audit together', () => {
  const helperStart = routes.indexOf('async function claimStudentForParent');
  const helperEnd = routes.indexOf('// Parent link student endpoint', helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  assert.match(routes.slice(helperStart, helperEnd), /session\?: mongoose\.ClientSession/);
  assert.match(routes.slice(helperStart, helperEnd), /\.\.\.\(session \? \{ session \} : \{\}\)/);

  for (const marker of [
    "router.post('/parents/link-student'",
    "router.post('/parents/confirm-link-child'",
  ]) {
    const start = routes.indexOf(marker);
    const end = routes.indexOf('\n});', start) + 4;
    assert.ok(start >= 0 && end > start, marker);
    const route = routes.slice(start, end);
    assert.match(route, /doesMongoSupportTransactions\(\)/);
    assert.match(route, /mongoose\.startSession\(\)/);
    assert.match(route, /session\.withTransaction\(async \(\) =>/);
  assert.match(route, /claimStudentForParent\([\s\S]*session\s*\)/);
    assert.match(route, /UserModel\.findOneAndUpdate\([\s\S]*role: 'parent'[\s\S]*session/);
    assert.match(route, /ParentModel\.findOneAndUpdate\([\s\S]*upsert: true, session/);
    assert.match(route, /recordMongoAudit\([\s\S]*session\s*\)/);
    assert.match(route, /finally \{[\s\S]*await session\.endSession\(\)/);
    assert.match(route, /status\(409\)/);
  }
});


test('public parent registration creates account, optional child claim, legacy profile, and audit atomically', () => {
  const start = routes.indexOf("router.post('/auth/register-parent'");
  const end = routes.indexOf("// Teacher self-signup", start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /doesMongoSupportTransactions\(\)/);
  assert.match(route, /mongoose\.startSession\(\)/);
  assert.match(route, /session\.withTransaction\(async \(\) =>/);
  assert.match(route, /UserModel\.create\(\[[\s\S]*role: 'parent'[\s\S]*\]\s*,\s*\{ session \}\)/);
  assert.match(route, /claimStudentForParent\([\s\S]*session\s*\)/);
  assert.match(route, /ParentModel\.create\(\[[\s\S]*linked_students: linkedStudentIds[\s\S]*\]\s*,\s*\{ session \}\)/);
  assert.match(route, /recordMongoAudit\([\s\S]*session\s*\)/);
  assert.match(route, /PARENT_STUDENT_ALREADY_LINKED/);
  assert.match(route, /status\(409\)/);
  assert.match(route, /finally \{[\s\S]*await session\.endSession\(\)/);
  assert.match(route, /status\(503\)[\s\S]*transaction support/);
  assert.doesNotMatch(route, /UserModel\.deleteOne\(/);
  assert.doesNotMatch(route, /StudentModel\.updateOne\([\s\S]*parent_user_id: newUserId/);
});

test('parent registration revalidates child admission identity inside its transaction', () => {
  const start = routes.indexOf("router.post('/auth/register-parent'");
  const end = routes.indexOf("// Teacher self-signup", start);
  const route = routes.slice(start, end);
  assert.match(route, /signupChildAdmissionNo/);
  assert.match(route, /signupChildDob/);
  assert.match(route, /StudentModel\.findOne\([\s\S]*_id: pendingStudentDoc\._id[\s\S]*admission_no:[\s\S]*dob: signupChildDob[\s\S]*\)\.session\(session\)/);
  assert.match(route, /PARENT_STUDENT_IDENTITY_CHANGED/);
});


test('admin parent linking updates the student claim, parent records, and audit in one transaction', () => {
  const start = routes.indexOf("router.post('/admin/parent-links/link'");
  const end = routes.indexOf("// 6. Admin Unlink Student from Parent", start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /doesMongoSupportTransactions\(\)/);
  assert.match(route, /mongoose\.startSession\(\)/);
  assert.match(route, /session\.withTransaction\(async \(\) =>/);
  assert.match(route, /claimStudentForParent\([\s\S]*session\s*\)/);
  assert.match(route, /UserModel\.findOneAndUpdate\([\s\S]*role: 'parent'[\s\S]*session/);
  assert.match(route, /ParentModel\.findOneAndUpdate\([\s\S]*upsert: true, session/);
  assert.match(route, /recordMongoAudit\([\s\S]*session\s*\)/);
  assert.match(route, /PARENT_STUDENT_ALREADY_LINKED/);
  assert.match(route, /status\(409\)/);
  assert.match(route, /finally \{[\s\S]*await session\.endSession\(\)/);
  assert.match(route, /status\(503\)[\s\S]*transaction support/);
  assert.doesNotMatch(route, /StudentModel\.updateOne\([\s\S]*parent_user_id: canonicalParentId/);
});


test('parent self-service unlink verifies current ownership and commits all relationship cleanup with its audit', () => {
  const start = routes.indexOf("router.post('/parents/unlink-child'");
  const end = routes.indexOf('// Parent directory & profile CRUD', start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /doesMongoSupportTransactions\(\)/);
  assert.match(route, /mongoose\.startSession\(\)/);
  assert.match(route, /session\.withTransaction\(async \(\) =>/);
  assert.match(route, /parent_user_id: \{ \$in: \[canonicalUserId, userDoc\._id\.toString\(\), null, ''\] \}/);
  assert.match(route, /matchedCount !== 1/);
  assert.match(route, /UserModel\.updateOne\([\s\S]*\{ session \}\s*\)/);
  assert.match(route, /ParentModel\.updateMany\([\s\S]*\{ session \}\s*\)/);
  assert.match(route, /recordMongoAudit\([\s\S]*session\s*\)/);
  assert.match(route, /status\(409\)/);
  assert.match(route, /finally \{[\s\S]*await session\.endSession\(\)/);
});


test('parent self-service linking revalidates student identity inside each transaction attempt', () => {
  const admissionStart = routes.indexOf("router.post('/parents/link-student'");
  const admissionEnd = routes.indexOf('\n});', admissionStart) + 4;
  const admissionRoute = routes.slice(admissionStart, admissionEnd);
  assert.match(admissionRoute, /claimedStudent = null/);
  assert.match(admissionRoute, /StudentModel\.findOne\([\s\S]*_id: studentDoc\._id[\s\S]*admission_no:[\s\S]*dob: cleanDob[\s\S]*\)\.session\(session\)/);
  assert.match(admissionRoute, /claimStudentForParent\(currentStudentDoc[\s\S]*session\)/);
  assert.match(admissionRoute, /PARENT_STUDENT_IDENTITY_CHANGED/);
  assert.match(admissionRoute, /status\(409\)/);

  const confirmStart = routes.indexOf("router.post('/parents/confirm-link-child'");
  const confirmEnd = routes.indexOf('\n});', confirmStart) + 4;
  const confirmRoute = routes.slice(confirmStart, confirmEnd);
  assert.match(confirmRoute, /claimedStudent = null/);
  assert.match(confirmRoute, /StudentModel\.findOne\(\{ _id: studentDoc\._id \}\)\.session\(session\)/);
  assert.match(confirmRoute, /currentStudentDoc\.father_name/);
  assert.match(confirmRoute, /claimStudentForParent\(currentStudentDoc[\s\S]*session\)/);
  assert.match(confirmRoute, /PARENT_STUDENT_IDENTITY_CHANGED/);
  assert.match(confirmRoute, /status\(409\)/);
});


test('parent child unlink recomputes the primary child from the live transactional parent record', () => {
  const start = routes.indexOf("router.post('/parents/unlink-child'");
  const end = routes.indexOf('// Parent directory & profile CRUD', start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /session\.withTransaction\(async \(\) =>/);
  assert.match(route, /UserModel\.findOne\(\{[\s\S]*_id: userDoc\._id,[\s\S]*role: 'parent',[\s\S]*\}\)\.session\(session\)/);
  assert.match(route, /const currentLinkedIds = Array\.isArray\(currentParentUser\.linked_student_ids\)/);
  assert.match(route, /const filteredIds = currentLinkedIds\.filter/);
  assert.match(route, /nextActiveChildId =[\s\S]*currentParentUser\.linked_id/);
  assert.match(route, /UserModel\.updateOne\(\s*\{\s*_id:\s*userDoc\._id,\s*role:\s*'parent'\s*\}/);
  assert.match(route, /userUpdate\.matchedCount !== 1/);
  assert.match(route, /ownershipConfirmed = true/);
  assert.doesNotMatch(route, /const filteredIds = \(userDoc\.linked_student_ids/);
});

test('parent attendance, published results, and homework feeds use current parent-child ownership', () => {
  const attendanceStart = routes.indexOf("router.get('/attendance'");
  const attendanceEnd = routes.indexOf("router.post('/attendance/batch'", attendanceStart);
  assert.ok(attendanceStart >= 0 && attendanceEnd > attendanceStart);
  const attendanceRoute = routes.slice(attendanceStart, attendanceEnd);
  assert.match(attendanceRoute, /getLinkedStudentIdsForParent\(req\.user\)/);
  assert.match(attendanceRoute, /Array\.from\(childIds\)\.some\(id => parentStudentIds\.has\(id\)\)/);
  assert.match(attendanceRoute, /student_id:\s*\{\s*\$in:\s*allowedIds\s*\}/);

  const studentAttendanceStart = routes.indexOf("router.get('/attendance/student/:studentId'");
  const studentAttendanceEnd = routes.indexOf('// 9. FEE MANAGEMENT', studentAttendanceStart);
  assert.ok(studentAttendanceStart >= 0 && studentAttendanceEnd > studentAttendanceStart);
  const studentAttendanceRoute = routes.slice(studentAttendanceStart, studentAttendanceEnd);
  assert.match(studentAttendanceRoute, /getLinkedStudentIdsForParent\(req\.user\)/);
  assert.match(studentAttendanceRoute, /Array\.from\(targetIds\)\.some\(tid => parentStudentIds\.has\(tid\)\)/);

  const resultsStart = routes.indexOf("router.get('/results'");
  const resultsEnd = routes.indexOf("router.post('/results'", resultsStart);
  assert.ok(resultsStart >= 0 && resultsEnd > resultsStart);
  const resultsRoute = routes.slice(resultsStart, resultsEnd);
  assert.match(resultsRoute, /getLinkedStudentIdsForParent\(req\.user\)/);
  assert.match(resultsRoute, /published:\s*\{\s*\$ne:\s*false\s*\}/);
  assert.match(resultsRoute, /requestedChildAliases\.some\(id => parentStudentIds\.has\(id\)\)/);
  assert.match(resultsRoute, /student_id:\s*\{\s*\$in:\s*targetStudentFilter\s*\}/);

  const homeworkStart = routes.indexOf("router.get('/homework'");
  const homeworkEnd = routes.indexOf('// Read the authenticated account from MongoDB', homeworkStart);
  assert.ok(homeworkStart >= 0 && homeworkEnd > homeworkStart);
  const homeworkRoute = routes.slice(homeworkStart, homeworkEnd);
  assert.match(homeworkRoute, /fetchLinkedStudentsForParentUser\(req\.user\.id,\s*req\.user\.email\)/);

  const linkedStudentsStart = routes.indexOf('async function fetchLinkedStudentsForParentUser');
  const linkedStudentsEnd = routes.indexOf('async function claimStudentForParent', linkedStudentsStart);
  assert.ok(linkedStudentsStart >= 0 && linkedStudentsEnd > linkedStudentsStart);
  const linkedStudentsHelper = routes.slice(linkedStudentsStart, linkedStudentsEnd);
  assert.match(linkedStudentsHelper, /userDoc\.role\s*!==\s*'parent'\s*\|\|\s*userDoc\.status\s*!==\s*'active'/);
  assert.match(linkedStudentsHelper, /getLinkedStudentIdsForParent\(/);
  assert.match(linkedStudentsHelper, /parent_user_id:\s*\{\s*\$in:\s*parentIds\s*\}/);
});
