import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { normalizeAcademicClassName, normalizeAcademicSectionName } from './classAccess.ts';

test('class labels normalize formatting-only differences', () => {
  assert.equal(normalizeAcademicClassName('F.Sc'), normalizeAcademicClassName('FSc'));
  assert.equal(normalizeAcademicClassName('Grade 10'), normalizeAcademicClassName('Class 10'));
  assert.equal(normalizeAcademicClassName('  f.sc   pre-medical '), 'fscpremedical');
});

test('distinct academic classes do not collapse to the same key', () => {
  assert.notEqual(normalizeAcademicClassName('Class 1'), normalizeAcademicClassName('Class 10'));
  assert.notEqual(normalizeAcademicClassName('F.Sc Pre-Medical'), normalizeAcademicClassName('F.Sc Pre-Engineering'));
});

test('empty and punctuation-only labels cannot produce a usable class key', () => {
  assert.equal(normalizeAcademicClassName(''), '');
  assert.equal(normalizeAcademicClassName('---'), '');
});


test('class-name normalization resolves punctuation-only stream label variants', () => {
  assert.equal(normalizeAcademicClassName('F.sc'), normalizeAcademicClassName('F.Sc.'));
  assert.equal(normalizeAcademicClassName('F.sc'), normalizeAcademicClassName('FSc'));
});


test('section labels normalize the optional Section prefix and whitespace', () => {
  assert.equal(normalizeAcademicSectionName('Section A'), normalizeAcademicSectionName('A'));
  assert.equal(normalizeAcademicSectionName(' section   B '), 'b');
  assert.notEqual(normalizeAcademicSectionName('A'), normalizeAcademicSectionName('B'));
});

test('admission placement is validated before approval status is persisted', () => {
  const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
  const start = routes.indexOf("router.put('/admissions/:id/status'");
  const end = routes.indexOf("router.delete('/admissions/:id'", start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  const classValidation = route.indexOf('resolveExistingClassDoc(existingDoc.class_applying)');
  const existingStudentCheck = route.search(/(?:const\s+)?existingMongoStudent = await StudentModel\.findOne/);
  const statusWrite = route.indexOf('AdmissionModel.findOneAndUpdate');
  assert.ok(classValidation >= 0 && statusWrite > classValidation);
  assert.ok(existingStudentCheck >= 0 && statusWrite > existingStudentCheck);
  assert.match(route, /existingClassKey !== requestedClassKey/);
  assert.match(route, /class_name: canonicalClassName/);
  assert.match(route, /section: admissionSectionName/);
});

test('teacher attendance writes the enrolled student class and section, not client labels', () => {
  const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
  const start = routes.indexOf("router.post('/teacher/attendance'");
  const end = routes.indexOf('// 20.6 Exam Results', start);
  assert.ok(start >= 0 && end > start);
  const route = routes.slice(start, end);
  assert.match(route, /class_name: studentDoc\.class_name/);
  assert.match(route, /sanitizePlainText\(studentDoc\.section \|\| 'A', 60\)/);
});

test('teacher attendance modal loads a fresh roster for its selected class and section', () => {
  const portal = readFileSync(new URL('../src/components/TeacherPortal.tsx', import.meta.url), 'utf8');
  assert.match(portal, /handleOpenMarkAttendanceForClass/);
  assert.match(portal, /api\.getTeacherStudents\(\{ class_name: className, section: sectionName \}\)/);
  assert.match(portal, /setAttendanceRoster\(activeRoster\.map/);
  assert.match(portal, /handleOpenMarkAttendance = async \(\) => \{\s*await handleOpenMarkAttendanceForScope\(selectedClass, selectedSection\)/);
});

test('admin student enrollment submits the selected academic class record ID', () => {
  const admin = readFileSync(new URL('../src/components/AdminDashboard.tsx', import.meta.url), 'utf8');
  assert.match(admin, /name="class_id" required/);
  assert.match(admin, /class_id: form\.class_id\.value/);
  assert.match(admin, /classes\.find\(item => item\.id === form\.class_id\.value\)\?\.name/);
});

test('student creation validates the selected class record ID and stores its canonical name', () => {
  const routes = readFileSync(new URL('./routes.ts', import.meta.url), 'utf8');
  assert.match(routes, /resolveExistingClassDocById\(rawClassId\)/);
  assert.match(routes, /validateClassAndSectionForRelation\(requestedClassName, section, undefined, class_id\)/);
  assert.match(routes, /const cleanClassName = classSectionCheck\.className/);
});

 
test('student self-signup uses canonical names from the live academic class catalog', () => {
  const modal = readFileSync(new URL('../src/components/LoginModal.tsx', import.meta.url), 'utf8');
  assert.match(modal, /api\.getClasses\(\)/);
  assert.match(modal, /studentClasses\.map\(classItem/);
  assert.match(modal, /value={classItem\.name}/);
  assert.match(modal, /studentClasses\.some\(item => item\.name === stdClassName\)/);
  assert.doesNotMatch(modal, /<option value="Grade 10 - Matric">/);
});


test('admin fee generation loads all student pages instead of relying on the default 100-record list', () => {
  const dashboard = readFileSync(new URL('../src/components/AdminDashboard.tsx', import.meta.url), 'utf8');
  assert.ok(dashboard.includes('api.getStudents({ limit: pageSize, page })'));
  assert.ok(dashboard.includes('const pageSize = 200'));
  assert.ok(dashboard.includes('feeGenerationStudents.filter'));
  assert.ok(dashboard.includes('feeGenerationStudents.map'));
  assert.ok(dashboard.includes('handleOpenCreateFeeModal'));
});


test('student pay outstanding dues loads a fresh unpaid voucher before opening the payment form', () => {
  const portal = readFileSync(new URL('../src/components/StudentPortal.tsx', import.meta.url), 'utf8');
  assert.ok(portal.includes('const handleOpenPayModal = async (targetFee?: FeeRecord)'));
  assert.ok(portal.includes('api.getFees('));
  assert.ok(portal.includes('Number(fee.pending_amount) > 0'));
  assert.ok(portal.includes('setPayingFee(selectedFee)'));
  assert.ok(portal.includes('setShowPayModal(true)'));
  assert.ok(portal.includes('payVoucherLoading'));
  assert.ok(portal.includes('payActionError'));
});


test('admin payment proof viewer supports authenticated private image and PDF documents', () => {
  const admin = readFileSync(new URL('../src/components/AdminDashboard.tsx', import.meta.url), 'utf8');
  const viewer = readFileSync(new URL('../src/components/ui/AuthenticatedDocument.tsx', import.meta.url), 'utf8');
  const student = readFileSync(new URL('../src/components/StudentPortal.tsx', import.meta.url), 'utf8');
  assert.ok(admin.includes('<AuthenticatedDocument'));
  assert.ok(viewer.includes("src.includes('/api/documents/')"));
  assert.ok(viewer.includes("detectedType !== 'application/pdf'"));
  assert.ok(viewer.includes('URL.createObjectURL(blob)'));
  assert.ok(student.includes('api.uploadFile(dataUrl, file.name)'));
  assert.ok(student.includes('application/pdf'));
});


test('student sees selected deposit slip image or PDF preview before submitting payment', () => {
  const student = readFileSync(new URL('../src/components/StudentPortal.tsx', import.meta.url), 'utf8');
  assert.ok(student.includes('Preview your deposit slip before submitting'));
  assert.ok(student.includes('Selected bank deposit slip preview'));
  assert.ok(student.includes('title="Deposit slip preview"'));
  assert.ok(student.includes('setPaySlipPreviewUrl(reader.result)'));
});
