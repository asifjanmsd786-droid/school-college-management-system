import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildStudentParentClaimFilter } from './parentAccess.ts';
import { isClassAssignedToTeacher, normalizeClassAccessLabel, normalizeAcademicClassName } from './classAccess.ts';
import { isTeacherSubjectAssigned, isTeacherAssignedToClassSection } from './teacherHomeworkAccess.ts';

const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
const publicTeacherDirectoryConfig = readFileSync(new URL('./publicTeacherDirectory.ts', import.meta.url), 'utf8');
const teacherDashboardScopeConfig = readFileSync(new URL('./teacherDashboardScope.ts', import.meta.url), 'utf8');
const envConfig = readFileSync(new URL('./config/env.ts', import.meta.url), 'utf8');
const authConfig = readFileSync(new URL('./auth.ts', import.meta.url), 'utf8');
const aiServiceConfig = readFileSync(new URL('./services/aiAssistantService.ts', import.meta.url), 'utf8');
const adminAiUi = readFileSync(new URL('../src/components/AdminAiAssistant.tsx', import.meta.url), 'utf8');
const teacherPortalUi = readFileSync(new URL('../src/components/TeacherPortal.tsx', import.meta.url), 'utf8');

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

test('parent child linking uses one atomic conditional ownership update after name/class/roll discovery', () => {
  const helperStart = routes.indexOf('async function claimStudentForParent');
  const helperEnd = routes.indexOf('// 1. Find Child for Parent Linking', helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const helper = routes.slice(helperStart, helperEnd);
  assert.ok(helper.includes('StudentModel.findOneAndUpdate('));
  assert.ok(helper.includes('buildStudentParentClaimFilter(studentDoc._id, canonicalUserId, mongoUserId)'));
  assert.ok(helper.includes('$set: { parent_user_id: canonicalUserId }'));

  const findStart = routes.indexOf("router.post('/parents/find-child'");
  const confirmStart = routes.indexOf("router.post('/parents/confirm-link-child'");
  const unlinkStart = routes.indexOf("router.post('/parents/unlink-child'");
  assert.ok(findStart >= 0 && confirmStart > findStart && unlinkStart > confirmStart);
  const findFlow = routes.slice(findStart, confirmStart);
  const confirmFlow = routes.slice(confirmStart, unlinkStart);
  for (const field of ['student_name', 'class_name', 'roll_no', 'father_name']) {
    assert.ok(findFlow.includes(field), `child discovery must verify ${field}`);
  }
  assert.ok(confirmFlow.includes('claimStudentForParent(studentDoc, canonicalUserId, userDoc._id.toString())'));
  assert.ok(confirmFlow.includes('$addToSet: { linked_student_ids: canonicalStudentId }'));
  assert.equal(confirmFlow.includes('studentDoc.save()'), false);
  assert.equal(routes.includes("router.post('/parents/link-student'"), false);

  const unlinkEnd = routes.indexOf('// Parent directory & profile CRUD', unlinkStart);
  const unlinkFlow = routes.slice(unlinkStart, unlinkEnd);
  assert.ok(unlinkFlow.includes('StudentModel.updateOne('));
  assert.ok(unlinkFlow.includes('parent_user_id: { $in:'));
  assert.equal(unlinkFlow.includes('studentDoc.save()'), false);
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
  assert.match(route, /buildPendingFeePaymentTransitionFilter\(\)/);
  assert.match(route, /\$set: \{ status: 'Processing', verification_status: 'Pending' \}/);
  assert.match(routes, /function buildPendingFeePaymentTransitionFilter[\s\S]*status: 'Pending Verification'/);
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
  assert.match(route, /buildPendingFeePaymentTransitionFilter\(\)/);
  assert.match(route, /status: 'Rejected'/);
  assert.match(routes, /function buildPendingFeePaymentTransitionFilter[\s\S]*status: 'Pending Verification'/);
  assert.match(route, /findOneAndUpdate\(/);
  assert.doesNotMatch(route, /paymentDoc\.save\(\)/);
});

test('private notifications are scoped to their user and admin broadcasts stay admin-only', () => {
  const helperStart = routes.indexOf('function buildNotificationVisibilityFilter');
  const routeStart = routes.indexOf("router.get('/notifications'");
  const routeEnd = routes.indexOf('// 15. USER MANAGEMENT', routeStart);
  assert.ok(helperStart >= 0 && routeStart > helperStart && routeEnd > routeStart);
  const notificationCode = routes.slice(helperStart, routeEnd);
  assert.match(notificationCode, /\{ user_id: \{ \$in: allowedUserIds \} \}/);
  assert.match(notificationCode, /\{ role: 'all' \}/);
  assert.match(notificationCode, /userRole === 'super_admin' \|\| userRole === 'admin'/);
  assert.doesNotMatch(notificationCode, /\{ role: userRole \}/);
  assert.match(notificationCode, /findOneAndUpdate\([\s\S]*buildNotificationVisibilityFilter/);
  assert.match(notificationCode, /buildNotificationVisibilityFilter\(userRole, allowedUserIds\)/);
});

test('notification read and mark-all-read use the same private visibility filter', () => {
  const start = routes.indexOf("router.get('/notifications'");
  const end = routes.indexOf('// 15. USER MANAGEMENT', start);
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

test('legacy class-level teacher assignments fail closed until explicit sections are assigned', () => {
  assert.equal(isTeacherAssignedToClassSection(['Grade 2'], [], '2', 'B'), false);
  assert.equal(isTeacherAssignedToClassSection(['Grade 2'], [{ class_name: 'Grade 2', section: '', subject: 'Math' }], '2', 'B'), false);
  assert.equal(isTeacherAssignedToClassSection(['Grade 2'], [{ class_name: 'Grade 2', section: 'B', subject: 'Math' }], '2', 'B'), true);
  assert.equal(isTeacherAssignedToClassSection(['Grade 2'], [], '3', 'B'), false);
});

test('teacher portal read and write routes enforce section-level assignment checks', () => {
  const routesToCheck = [
    "router.get('/teacher/students'",
    "router.get('/teacher/attendance'",
    "router.get('/teacher/results'",
    "router.post('/teacher/attendance'",
    "router.post('/teacher/results'",
    "router.get('/teacher/dashboard'",
  ];
  for (const marker of routesToCheck) {
    const start = routes.indexOf(marker);
    const end = routes.indexOf('\n});', start) + 4;
    assert.ok(start >= 0 && end > start, marker);
    const route = routes.slice(start, end);
    if (marker === "router.get('/teacher/dashboard'") {
      assert.match(route, /buildTeacherClassSectionFilter/);
      assert.match(route, /StudentModel\.find\(classSectionFilter\)/);
      assert.match(route, /AttendanceModel\.find\(classSectionFilter\)/);
      assert.match(route, /ResultModel\.find\(classSectionFilter\)/);
    } else {
      assert.match(route, /isTeacherAssignedToClassSection/);
    }
  }
});

test('teacher class overview only counts and lists assigned sections', () => {
  const start = routes.indexOf("router.get('/teacher/classes'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /getTeacherPanelAssignmentScopes\(teacherIds, teacher\)/);
  assert.match(route, /studentsInClass[\s\S]*isTeacherAssignedToClassSection/);
  assert.match(route, /mongoSections[\s\S]*isTeacherAssignedToClassSection/);
  assert.match(route, /todayAttendanceMarked[\s\S]*classAssignments\.every/);
  assert.match(route, /normalizeAcademicSectionName\(attendance\.section \|\| 'A'\)/);
  assert.match(route, /StudentModel\.find\(\{ academic_status: 'Active' \}\)/);
});

test('teacher portal chooses its initial class and section from the scoped classes endpoint', () => {
  assert.match(teacherPortalUi, /const firstAssignedClass = Array\.isArray\(classes\)/);
  assert.match(teacherPortalUi, /const targetClass = firstAssignedClass\?\.class_name \|\| ''/);
  assert.doesNotMatch(teacherPortalUi, /const targetClass = dash\?\.assignedClasses\?\.\[0\] \|\| prof\?\.classes\?\.\[0\]/);
});

test('teacher subject allocations feed the same section scopes used by the class overview', () => {
  assert.match(routes, /function normalizeTeacherAssignmentName/);
  assert.ok(routes.includes(String.raw`    .replace(/\s*\([^)]*\)\s*$/, '')`));
  assert.ok(routes.includes(String.raw`    .replace(/^(?:mr|mrs|ms|miss|sir|teacher)\.?\s*/i, '')`));
  assert.match(routes, /SubjectModel\.find\(\{ status: \{ \$ne: 'Inactive' \} \}\)/);
  assert.match(routes, /SectionModel\.find\(\{ class_name: \{ \$in: classNames \} \}\)/);
  assert.match(routes, /getTeacherPanelAssignmentScopes\(teacherIds, teacher\)/);
});

test('teacher timetable uses exact owner matching rather than partial name matching', () => {
  const start = routes.indexOf("router.get('/teacher/timetable'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /buildTeacherTimetableFilter\(timetableTeacherNames, classSectionFilter\)/);
  assert.match(route, /assignment\.teacher_name/);
  assert.doesNotMatch(route, /\.includes\(teacher\.name/);
});

test('teacher AI query scopes student, attendance, and result data to assigned sections', () => {
  const start = routes.indexOf("router.post('/teacher/ai/query'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /getTeacherAssignmentScopes\(teacherIds\)/);
  assert.match(route, /buildTeacherExplicitSectionFilter\(\s*aiAssignedClasses,\s*assignmentScopes\s*\)/);
  assert.match(route, /const teacherScopeFilter = buildTeacherExplicitSectionFilter/);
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

test('teacher marks read and save routes use the same roster subject assignment scope', () => {
  const readStart = routes.indexOf("router.get('/teacher/results'");
  const readEnd = routes.indexOf('\n});', readStart) + 4;
  assert.ok(readStart >= 0 && readEnd > readStart);
  const readRoute = routes.slice(readStart, readEnd);
  assert.match(readRoute, /getTeacherPanelAssignmentScopes\(teacherIds, teacher\)/);
  assert.match(readRoute, /assignmentScopes\.some\(scope[\s\S]*normalizeAcademicClassName\(scope\.class_name\)/);
  assert.match(readRoute, /isTeacherAssignedToClassSection/);

  const saveStart = routes.indexOf("router.post('/teacher/results'");
  const saveEnd = routes.indexOf('\n});', saveStart) + 4;
  assert.ok(saveStart >= 0 && saveEnd > saveStart);
  const saveRoute = routes.slice(saveStart, saveEnd);
  assert.match(saveRoute, /getTeacherPanelAssignmentScopes\(teacherIds, teacher\)/);
  assert.match(saveRoute, /isTeacherSubjectAssigned/);
  assert.match(saveRoute, /ResultModel\.create/);
  assert.match(saveRoute, /existingDoc\.save\(\)/);
});

test('teacher homework read and delete routes revalidate current assignment scope', () => {
  const readStart = routes.indexOf("router.get('/teacher/homework'");
  const readEnd = routes.indexOf('\n});', readStart) + 4;
  assert.ok(readStart >= 0 && readEnd > readStart);
  const readRoute = routes.slice(readStart, readEnd);
  assert.match(readRoute, /getTeacherPanelAssignmentScopes\(teacherIds, teacher\)/);
  assert.doesNotMatch(readRoute, /getTeacherAssignmentScopes\(teacherIds\)/);
  assert.match(readRoute, /authorizedDocs = docs\.filter[\s\S]*isTeacherAssignedToClassSection/);

  const deleteStart = routes.indexOf("router.delete('/teacher/homework/:id'");
  const deleteEnd = routes.indexOf('\n});', deleteStart) + 4;
  assert.ok(deleteStart >= 0 && deleteEnd > deleteStart);
  const deleteRoute = routes.slice(deleteStart, deleteEnd);
  assert.match(deleteRoute, /ownedHomework = await HomeworkModel\.findOne/);
  assert.match(deleteRoute, /isTeacherAssignedToClassSection/);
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
  assert.match(route, /filter\(r => isTeacherAssignedToClassSection/);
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
  assert.match(route, /claimStudentForParent\(studentDoc, canonicalParentId, parentUser\._id\.toString\(\)\)/);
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


test('parent child class verification uses canonical equality and never substring matching', () => {
  const start = routes.indexOf('function isStudentClassMatch(');
  const end = routes.indexOf('function isStudentRollMatch', start);
  assert.ok(start >= 0 && end > start);
  const helper = routes.slice(start, end);
  assert.ok(helper.includes('normalizeAcademicClassName(studentClass)'));
  assert.ok(helper.includes('normalizeAcademicClassName(inputClass)'));
  assert.ok(helper.includes('studentClassKey === inputClassKey'));
  assert.equal(helper.includes('.includes('), false);
  assert.equal(normalizeAcademicClassName('Class 1'), '1');
  assert.equal(normalizeAcademicClassName('Grade 1'), '1');
  assert.equal(normalizeAcademicClassName('Class 10'), '10');
  assert.notEqual(normalizeAcademicClassName('Class 1'), normalizeAcademicClassName('Class 10'));
});

test('public parent signup does not use admission number or date of birth to link children', () => {
  const start = routes.indexOf("router.post('/auth/register-parent'");
  const end = routes.indexOf("router.post('/auth/register-teacher'", start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  for (const legacyField of ['child_admission_no', 'child_dob', 'admission_no', 'pendingStudentDoc']) {
    assert.equal(route.includes(legacyField), false, `parent signup must not use ${legacyField}`);
  }
  assert.ok(route.includes('linked_student_ids: linkedStudentIds'));
  assert.ok(route.includes('const linkedStudentIds: string[] = []'));
  assert.ok(route.includes('linked_students: []'));
  assert.ok(route.includes('ParentModel.create('));
  assert.equal(routes.includes("router.post('/parents/link-student'"), false);
});
test('public teacher directory delegates to an explicit privacy-safe projection', () => {
  const start = routes.indexOf("router.get('/teachers'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.ok(route.includes("TeacherModel.find(isAdminCaller ? {} : { status: 'Active' })"));
  assert.ok(route.includes('toPublicTeacherDirectory(teachers)'));
  assert.equal(route.includes('const publicTeachers = teachers.map'), false);

  assert.ok(publicTeacherDirectoryConfig.includes("status === 'Active'"));
  assert.ok(publicTeacherDirectoryConfig.includes('id: teacher.id'));
  assert.ok(publicTeacherDirectoryConfig.includes('name: teacher.name'));
  assert.ok(publicTeacherDirectoryConfig.includes('qualification: teacher.qualification'));
  assert.ok(publicTeacherDirectoryConfig.includes('subject: teacher.subject'));
  assert.equal(publicTeacherDirectoryConfig.includes('...teacher,'), false);
  for (const privateField of ['user_id', 'father_name', 'cnic', 'contact_no', 'email', 'joining_date']) {
    assert.equal(publicTeacherDirectoryConfig.includes(privateField + ':'), false);
  }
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

test('teacher dashboard timetable uses exact teacher-name matching', () => {
  const start = routes.indexOf("router.get('/teacher/dashboard'");
  const end = routes.indexOf('\n});', start) + 4;
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /buildTeacherTimetableFilter\(timetableTeacherNames, classSectionFilter\)/);
  assert.match(route, /assignment\.teacher_name/);
  assert.match(route, /TimetableModel\.find\(timetableFilter\)/);
  assert.match(teacherDashboardScopeConfig, /teacher_name: \{ \$in: patterns \}/);
  assert.doesNotMatch(route, /teacher_name\.toLowerCase\(\)\.includes/);
});


test('teacher self-registration creates the teacher profile and login account in one MongoDB transaction', () => {
  const start = routes.indexOf("router.post('/auth/register-teacher'");
  const end = routes.indexOf('// Helper matching functions for parent-child verification', start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /const session = await mongoose\.startSession\(\)/);
  assert.match(route, /await session\.withTransaction\(async \(\) => \{/);
  assert.match(route, /await teacherDoc\.save\(\{ session \}\)/);
  assert.match(route, /await userDoc\.save\(\{ session \}\)/);
  assert.match(route, /await session\.endSession\(\)/);
  assert.ok(route.indexOf('await session.withTransaction') < route.indexOf('AuditLogModel.create'));
  assert.ok(route.indexOf('await session.withTransaction') < route.indexOf('NotificationModel.create'));
  assert.doesNotMatch(route, /TeacherModel\.create\(/);
  assert.doesNotMatch(route, /UserModel\.create\(/);
});


test('teacher approval atomically activates the pending account, profile, assignments, and audit log', () => {
  const start = routes.indexOf("router.post('/admin/teacher-requests/:id/approve'");
  const end = routes.indexOf('// Reject teacher application', start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /session\.withTransaction\(async \(\) => \{/);
  assert.match(route, /status: 'pending'/);
  assert.match(route, /userDoc\.save\(\{ session \}\)/);
  assert.match(route, /teacherDoc\.save\(\{ session \}\)/);
  assert.match(route, /TeacherAssignmentModel\.create\(\[/);
  assert.match(route, /\{ session \}\)/);
  assert.match(route, /recordMongoAudit\([\s\S]*session/);
  assert.match(route, /await session\.endSession\(\)/);
  assert.ok(route.indexOf('await session.withTransaction') < route.indexOf('NotificationModel.create'));
  assert.match(route, /PENDING_TEACHER_NOT_FOUND/);
});

test('teacher rejection is an atomic one-time pending-to-inactive transition', () => {
  const start = routes.indexOf("router.post('/admin/teacher-requests/:id/reject'");
  const end = routes.indexOf('// Admin Teacher Tasks / Responsibilities Management', start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /session\.withTransaction\(async \(\) => \{/);
  assert.match(route, /status: 'pending'/);
  assert.match(route, /userDoc\.save\(\{ session \}\)/);
  assert.match(route, /teacherDoc\.save\(\{ session \}\)/);
  assert.match(route, /recordMongoAudit\([\s\S]*session/);
  assert.match(route, /sanitizePlainText\(rawReason, 500\)/);
  assert.match(route, /await session\.endSession\(\)/);
  assert.match(route, /PENDING_TEACHER_NOT_FOUND/);
});
