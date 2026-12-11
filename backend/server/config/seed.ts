import fs from 'fs';
import path from 'path';
import {
  UserModel,
  StudentModel,
  TeacherModel,
  ParentModel,
  ClassModel,
  SectionModel,
  SubjectModel,
  EnrollmentModel,
  AttendanceModel,
  ExamModel,
  ResultModel,
  FeeModel,
  FeePaymentModel,
  AdmissionModel,
  TimetableModel,
  AnnouncementModel,
  SchoolEventModel,
  GalleryModel,
  ContactMessageModel,
  NotificationModel,
  AuditLogModel,
  SchoolSettingsModel,
} from '../models';

/**
 * Seeds and migrates data from data/db.json into MongoDB Atlas collections.
 * Ensures the database is fully seeded with realistic and complete operational data.
 */
export async function seedMongoFromLocal(): Promise<{ success: boolean; counts: Record<string, number> }> {
  const counts: Record<string, number> = {};
  const dataPath = path.resolve(process.cwd(), 'data', 'db.json');

  let localData: any = null;
  if (fs.existsSync(dataPath)) {
    try {
      const raw = fs.readFileSync(dataPath, 'utf-8');
      localData = JSON.parse(raw);
    } catch (e) {
      console.warn('[Mongo Seed] Could not read db.json:', e);
    }
  }

  // 1. Users & Profiles
  // Authentication credentials are intentionally NOT imported from db.json.
  // The first administrator is initialized separately from environment/setup values.
  // Existing MongoDB users remain untouched.
  counts.users = await UserModel.countDocuments();

  // 2. Students
  // Controlled one-time compatibility migration: db.json is read only to backfill
  // legacy IDs into MongoDB. Student APIs use MongoDB as the source of truth.
  if (localData?.students?.length) {
    for (const s of localData.students) {
      const existingById = await StudentModel.findOne({ id: s.id });
      const existingByAdmission = await StudentModel.findOne({ admission_no: s.admission_no });

      if (existingById && existingByAdmission && String(existingById._id) !== String(existingByAdmission._id)) {
        throw new Error(`[Mongo Seed] Duplicate student identity detected for ${s.id}/${s.admission_no}. Migration stopped to prevent duplicate records.`);
      }

      const existing = existingById || existingByAdmission;
      if (existing) {
        if (!existing.id) {
          existing.id = s.id;
          await existing.save();
        }
        continue;
      }

      await StudentModel.create({
        id: s.id,
        admission_no: s.admission_no,
        roll_no: s.roll_no || '01',
        full_name: s.full_name,
        father_name: s.father_name,
        dob: s.dob || '2010-01-01',
        gender: s.gender || 'Male',
        class_name: s.class_name,
        section: s.section || 'A',
        contact_no: s.contact_no || '',
        address: s.address || 'Paharpur, D.I. Khan',
        emergency_contact: s.emergency_contact || '',
        profile_image: s.profile_image || '',
        admission_date: s.admission_date || '2026-01-15',
        academic_status: s.academic_status || 'Active',
        parent_user_id: s.parent_user_id || '',
        user_id: s.user_id || '',
      });
    }
  }
  counts.students = await StudentModel.countDocuments();

  // 3. Teachers
  const teacherCount = await TeacherModel.countDocuments();
  if (teacherCount === 0 && localData?.teachers?.length) {
    for (const t of localData.teachers) {
      await TeacherModel.findOneAndUpdate(
        { email: t.email.toLowerCase() },
        {
          name: t.name,
          profile_photo: t.profile_photo || '',
          qualification: t.qualification || 'M.Sc',
          subject: t.subject,
          classes: t.classes || [],
          contact_no: t.contact_no || '',
          email: t.email.toLowerCase(),
          joining_date: t.joining_date || '2024-01-01',
          experience: t.experience || '5 Years',
          status: t.status || 'Active',
          bio: t.bio || '',
        },
        { upsert: true }
      );
    }
  }
  counts.teachers = await TeacherModel.countDocuments();

  // 4. Parents
  // Parent-role accounts are migrated as a focused Parent boundary. Their legacy
  // application IDs are preserved in both User.id and Parent.id; Mongo _id remains
  // the database identity only. Student links continue to use stable std_* IDs.
  if (localData?.users?.length) {
    for (const legacyUser of localData.users.filter((u: any) => u.role === 'parent')) {
      const legacyId = String(legacyUser.id || '').trim();
      const cleanEmail = String(legacyUser.email || '').trim().toLowerCase();
      if (!legacyId || !cleanEmail) continue;

      const [existingById, existingByEmail] = await Promise.all([
        UserModel.findOne({ id: legacyId }),
        UserModel.findOne({ email: cleanEmail }),
      ]);

      if (existingById && String(existingById._id) !== String(existingByEmail?._id || existingById._id)) {
        if (existingById.role !== 'parent') {
          throw new Error(`[Mongo Seed] Parent identity ${legacyId} conflicts with a non-parent Mongo user.`);
        }
      }
      if (existingByEmail && existingByEmail.role !== 'parent') {
        throw new Error(`[Mongo Seed] Parent email ${cleanEmail} already belongs to a non-parent Mongo user.`);
      }
      if (existingById && existingByEmail && String(existingById._id) !== String(existingByEmail._id)) {
        throw new Error(`[Mongo Seed] Duplicate parent identity detected for ${legacyId}/${cleanEmail}.`);
      }

      const userDoc = existingById || existingByEmail || await UserModel.create({
        id: legacyId,
        email: cleanEmail,
        password_hash: legacyUser.password_hash,
        name: legacyUser.name,
        role: 'parent',
        phone: legacyUser.phone || '',
        linked_id: legacyUser.linked_id || '',
        linked_student_ids: legacyUser.linked_student_ids || [],
        status: 'active',
      });

      let changed = false;
      if (!userDoc.id) { userDoc.id = legacyId; changed = true; }
      if (userDoc.role !== 'parent') throw new Error(`[Mongo Seed] User ${cleanEmail} is not a parent account.`);
      if (changed) await userDoc.save();

      await ParentModel.findOneAndUpdate(
        { id: legacyId },
        {
          id: legacyId,
          user_id: userDoc._id.toString(),
          name: legacyUser.name,
          father_name: legacyUser.name,
          phone: legacyUser.phone || '',
          email: cleanEmail,
          linked_students: Array.from(new Set(legacyUser.linked_student_ids || [])),
          status: userDoc.status === 'inactive' ? 'inactive' : 'active',
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
    }
  }

  // Also repair Parent documents already created by earlier partial Mongo syncs.
  const parentUsers = await UserModel.find({ role: 'parent' });
  for (const pu of parentUsers) {
    const parentId = pu.id || pu.email;
    await ParentModel.findOneAndUpdate(
      { $or: [{ id: parentId }, { email: pu.email.toLowerCase() }] },
      {
        id: parentId,
        user_id: pu._id.toString(),
        name: pu.name,
        father_name: pu.name,
        phone: pu.phone || '',
        email: pu.email.toLowerCase(),
        linked_students: Array.from(new Set(pu.linked_student_ids || [])),
        status: pu.status === 'inactive' ? 'inactive' : 'active',
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
  }
  counts.parents = await ParentModel.countDocuments();

  // 5. Classes
  const classCount = await ClassModel.countDocuments();
  if (classCount === 0 && localData?.classes?.length) {
    for (const c of localData.classes) {
      await ClassModel.findOneAndUpdate(
        { name: c.name },
        {
          name: c.name,
          grade_level: c.grade_level || '',
          stream: c.stream || 'General',
          monthly_tuition_fee: c.monthly_tuition_fee || 3500,
          capacity: c.capacity || 40,
          class_teacher: c.class_teacher || '',
        },
        { upsert: true }
      );
    }
  }
  counts.classes = await ClassModel.countDocuments();

  // 6. Sections
  const sectionCount = await SectionModel.countDocuments();
  if (sectionCount === 0) {
    const defaultSections = [
      { class_name: 'Class 8', name: 'A', capacity: 35, room: 'Room 101', teacher_name: 'Mr. Asif' },
      { class_name: 'Class 8', name: 'B', capacity: 35, room: 'Room 102', teacher_name: 'Mr. Tariq' },
      { class_name: 'Class 9', name: 'A', capacity: 35, room: 'Room 201', teacher_name: 'Mr. Rashid' },
      { class_name: 'Class 10', name: 'A', capacity: 35, room: 'Room 301', teacher_name: 'Mr. Bilal' },
    ];
    for (const s of defaultSections) {
      await SectionModel.findOneAndUpdate(
        { class_name: s.class_name, name: s.name },
        s,
        { upsert: true }
      );
    }
  }
  counts.sections = await SectionModel.countDocuments();

  // 7. Subjects
  const subjectCount = await SubjectModel.countDocuments();
  if (subjectCount === 0 && localData?.subjects?.length) {
    for (const s of localData.subjects) {
      await SubjectModel.findOneAndUpdate(
        { class_name: s.class_name, name: s.name },
        {
          class_name: s.class_name,
          name: s.name,
          code: s.code || '',
          teacher_name: s.teacher_name || '',
          weekly_periods: s.weekly_periods || 5,
        },
        { upsert: true }
      );
    }
  }
  counts.subjects = await SubjectModel.countDocuments();

  // 8. Timetable
  const timetableCount = await TimetableModel.countDocuments();
  if (timetableCount === 0 && localData?.timetable?.length) {
    for (const tt of localData.timetable) {
      await TimetableModel.create({
        class_name: tt.class_name,
        section: tt.section || 'A',
        subject: tt.subject,
        teacher_name: tt.teacher_name,
        day: tt.day,
        start_time: tt.start_time,
        end_time: tt.end_time,
        room: tt.room || 'Room 101',
      });
    }
  }
  counts.timetable = await TimetableModel.countDocuments();

  // 9. Exams
  const examCount = await ExamModel.countDocuments();
  if (examCount === 0 && localData?.exams?.length) {
    for (const ex of localData.exams) {
      await ExamModel.create({
        title: ex.title,
        term: ex.term || 'Mid-Term',
        academic_year: ex.academic_year || '2026',
        start_date: ex.start_date,
        end_date: ex.end_date,
        classes: ex.classes || ['Class 8', 'Class 9', 'Class 10'],
        status: 'Scheduled',
      });
    }
  }
  counts.exams = await ExamModel.countDocuments();

  // 10. Results
  const resultCount = await ResultModel.countDocuments();
  if (resultCount === 0 && localData?.results?.length) {
    for (const res of localData.results) {
      await ResultModel.create({
        exam_id: res.exam_id,
        exam_title: res.exam_title,
        student_id: res.student_id,
        student_name: res.student_name,
        class_name: res.class_name,
        section: res.section || 'A',
        subjects: res.subjects || [],
        total_marks: res.total_marks || 500,
        obtained_marks: res.obtained_marks || 450,
        percentage: res.percentage || 90,
        overall_grade: res.overall_grade || 'A1',
        remarks: res.remarks || 'Excellent',
        published: res.published !== false,
      });
    }
  }
  counts.results = await ResultModel.countDocuments();

  // 11. Fees
  const feeCount = await FeeModel.countDocuments();
  if (feeCount === 0 && localData?.fees?.length) {
    for (const f of localData.fees) {
      await FeeModel.create({
        student_id: f.student_id,
        student_name: f.student_name,
        class_name: f.class_name,
        fee_month: f.fee_month,
        year: f.year || 2026,
        tuition_fee: f.tuition_fee || 3500,
        admission_fee: f.admission_fee || 0,
        other_charges: f.other_charges || 0,
        total_amount: f.total_amount || 3500,
        paid_amount: f.paid_amount || 0,
        pending_amount: f.pending_amount || 0,
        due_date: f.due_date,
        status: f.status || 'Unpaid',
        payment_history: f.payment_history || [],
      });
    }
  }
  counts.fees = await FeeModel.countDocuments();

  // 12. Admissions
  const admissionCount = await AdmissionModel.countDocuments();
  if (admissionCount === 0 && localData?.admissions?.length) {
    for (const adm of localData.admissions) {
      await AdmissionModel.findOneAndUpdate(
        { application_no: adm.application_no },
        {
          application_no: adm.application_no,
          student_name: adm.student_name,
          father_name: adm.father_name,
          dob: adm.dob,
          gender: adm.gender || 'Male',
          class_applying: adm.class_applying,
          previous_school: adm.previous_school || '',
          parent_phone: adm.parent_phone,
          parent_email: adm.parent_email || '',
          address: adm.address || '',
          documents: adm.documents || [],
          status: adm.status || 'Pending',
          remarks: adm.remarks || '',
        },
        { upsert: true }
      );
    }
  }
  counts.admissions = await AdmissionModel.countDocuments();

  // 13. Announcements
  const announcementCount = await AnnouncementModel.countDocuments();
  if (announcementCount === 0 && localData?.announcements?.length) {
    for (const ann of localData.announcements) {
      await AnnouncementModel.create({
        title: ann.title,
        content: ann.content,
        category: ann.category || 'General',
        audience: ann.audience || 'All',
        date: ann.date || new Date().toISOString().split('T')[0],
        priority: ann.priority || 'Normal',
        author: ann.author || 'Administration',
        published: true,
      });
    }
  }
  counts.announcements = await AnnouncementModel.countDocuments();

  // 14. Events
  const eventCount = await SchoolEventModel.countDocuments();
  if (eventCount === 0 && localData?.events?.length) {
    for (const ev of localData.events) {
      await SchoolEventModel.create({
        title: ev.title,
        description: ev.description,
        date: ev.date,
        time: ev.time || '09:00 AM',
        location: ev.location || 'Main Auditorium',
        cover_image: ev.cover_image || '',
        status: ev.status || 'Upcoming',
        category: ev.category || 'General',
      });
    }
  }
  counts.events = await SchoolEventModel.countDocuments();

  // 15. Gallery
  const galleryCount = await GalleryModel.countDocuments();
  if (galleryCount === 0 && localData?.gallery?.length) {
    for (const gal of localData.gallery) {
      await GalleryModel.create({
        title: gal.title,
        caption: gal.caption || '',
        category: gal.category || 'Campus',
        image_url: gal.image_url,
        date: gal.date || new Date().toISOString().split('T')[0],
      });
    }
  }
  counts.gallery = await GalleryModel.countDocuments();

  // 16. Contact Messages
  const contactCount = await ContactMessageModel.countDocuments();
  if (contactCount === 0 && localData?.contact_messages?.length) {
    for (const cm of localData.contact_messages) {
      await ContactMessageModel.create({
        name: cm.name,
        email: cm.email,
        phone: cm.phone || '',
        subject: cm.subject,
        message: cm.message,
        read: cm.read || false,
        replied: false,
      });
    }
  }
  counts.contact_messages = await ContactMessageModel.countDocuments();

  // 17. School Settings
  const settingsCount = await SchoolSettingsModel.countDocuments();
  if (settingsCount === 0) {
    await SchoolSettingsModel.create({
      school_name: 'Shawan School and College',
      short_name: 'Shawan School & College',
      slogan: 'Excellence in Education, Character and Faith',
      location: '4X48+MRH, Rangpur Road, Paharpur, Dera Ismail Khan, Khyber Pakhtunkhwa, Pakistan',
      phone: '+92 300 1234567',
      email: 'info@shawanschool.edu.pk',
      admission_email: 'admissions@shawanschool.edu.pk',
      affiliation: 'BISE Dera Ismail Khan (Board of Intermediate and Secondary Education)',
    });
  }
  counts.settings = await SchoolSettingsModel.countDocuments();

  // 18. Ensure Core Operational Records (Ahmad Khan, Muhammad Ali, and Attendance)
  const ahmadStudent = await StudentModel.findOneAndUpdate(
    { admission_no: 'ADM-2026-015' },
    {
      id: 'std_adm_2026_015',
      admission_no: 'ADM-2026-015',
      roll_no: '102',
      full_name: 'Ahmad Khan',
      father_name: 'Tariq Khan',
      dob: '2010-04-12',
      gender: 'Male',
      class_name: 'Grade 9 - Matric',
      section: 'A',
      contact_no: '+92 300 9876543',
      emergency_contact: '+92 301 7766554',
      address: 'Main Bazar, Paharpur, D.I. Khan',
      admission_date: '2026-01-10',
      academic_status: 'Active',
    },
    { upsert: true, new: true }
  );

  const muhammadAli = await TeacherModel.findOneAndUpdate(
    { email: 'muhammad.ali@shawanschool.edu.pk' },
    {
      name: 'Sir Muhammad Ali',
      qualification: 'M.Sc Physics (Peshawar University), B.Ed',
      subject: 'Physics & Applied Sciences',
      classes: ['Grade 9 - Matric', 'Grade 10 - Matric', '1st Year F.Sc'],
      contact_no: '+92 301 5551234',
      email: 'muhammad.ali@shawanschool.edu.pk',
      joining_date: '2023-08-15',
      experience: '7 Years Experience',
      status: 'Active',
      bio: 'Senior Physics and Sciences instructor specializing in matric and intermediate board curricula.',
    },
    { upsert: true, new: true }
  );

  // Parent Tariq Khan
  if (ahmadStudent) {
    await ParentModel.findOneAndUpdate(
      { email: 'tariq.khan@gmail.com' },
      {
          id: 'usr_parent_tariq_khan',
        user_id: '',
        name: 'Tariq Khan',
        father_name: 'Haji Ghulam Khan',
        phone: '+92 300 9876543',
        email: 'tariq.khan@gmail.com',
        address: 'Paharpur, Dera Ismail Khan, KP',
        occupation: 'Local Business Owner / Merchant',
        linked_students: [ahmadStudent.id],
      },
      { upsert: true, new: true }
    );
  }

  // Ensure Fee for Ahmad Khan (Pending fee of Rs 3,500)
  if (ahmadStudent) {
    await FeeModel.findOneAndUpdate(
      { student_id: ahmadStudent._id.toString(), fee_month: 'September', year: 2026 },
      {
        student_id: ahmadStudent._id.toString(),
        student_name: ahmadStudent.full_name,
        class_name: ahmadStudent.class_name,
        fee_month: 'September',
        year: 2026,
        tuition_fee: 3500,
        admission_fee: 0,
        other_charges: 0,
        total_amount: 3500,
        paid_amount: 0,
        pending_amount: 3500,
        due_date: '2026-09-25',
        status: 'Unpaid',
        payment_history: [],
      },
      { upsert: true }
    );

    // Ensure Exam Result for Ahmad Khan
    await ResultModel.findOneAndUpdate(
      { student_id: ahmadStudent._id.toString(), exam_title: 'Mid-Term Examination 2026' },
      {
        exam_id: 'EXAM-2026-MID',
        exam_title: 'Mid-Term Examination 2026',
        student_id: ahmadStudent._id.toString(),
        student_name: ahmadStudent.full_name,
        class_name: ahmadStudent.class_name,
        section: ahmadStudent.section || 'A',
        subjects: [
          { subject_name: 'English Language', total_marks: 100, obtained_marks: 78, grade: 'B' },
          { subject_name: 'Urdu Literature', total_marks: 100, obtained_marks: 82, grade: 'A' },
          { subject_name: 'Mathematics', total_marks: 100, obtained_marks: 74, grade: 'B' },
          { subject_name: 'Physics & Applied Sciences', total_marks: 100, obtained_marks: 79, grade: 'B' },
          { subject_name: 'Islamiyat & Quranic Translation', total_marks: 50, obtained_marks: 44, grade: 'A' },
        ],
        total_marks: 450,
        obtained_marks: 357,
        percentage: 79.3,
        overall_grade: 'B',
        remarks: 'Good academic comprehension; attendance requires immediate improvement to meet 75% threshold.',
        published: true,
      },
      { upsert: true }
    );
  }

  // Ensure Attendance records exist
  const attCount = await AttendanceModel.countDocuments();
  if (attCount === 0 && ahmadStudent) {
    const studentsToMark = await StudentModel.find({ academic_status: 'Active' }).limit(10);
    const today = new Date().toISOString().split('T')[0];
    const dates = [
      '2026-09-15',
      '2026-09-16',
      '2026-09-17',
      '2026-09-18',
      '2026-09-19',
      '2026-09-22',
      '2026-09-23',
      '2026-09-24',
      '2026-09-25',
      '2026-09-26',
      '2026-09-29',
      '2026-09-30',
      today,
    ];

    for (const d of dates) {
      for (const st of studentsToMark) {
        // Ahmad Khan has attendance around ~70% (absent on 4 out of 13 days)
        const isAhmad = st.admission_no === ahmadStudent.admission_no;
        const isAbsentDate = isAhmad && (d === '2026-09-17' || d === '2026-09-23' || d === '2026-09-29' || d === today);
        const status = isAbsentDate ? 'Absent' : (d === today && st.roll_no === '112' ? 'Absent' : 'Present');

        await AttendanceModel.findOneAndUpdate(
          { student_id: st._id.toString(), date: d },
          {
            student_id: st._id.toString(),
            student_name: st.full_name,
            class_name: st.class_name,
            section: st.section || 'A',
            date: d,
            status,
            remarks: status === 'Absent' ? 'Uninformed absent' : 'Present in class',
            marked_by: 'Class Incharge',
          },
          { upsert: true }
        );
      }
    }
  }
  counts.attendance = await AttendanceModel.countDocuments();

  console.log('[Mongo Seed] MongoDB Atlas collections seeded and verified successfully:', counts);
  return { success: true, counts };
}
