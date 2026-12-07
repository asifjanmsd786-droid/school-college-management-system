  }
});

// ==========================================
// 8. ATTENDANCE SYSTEM (MONGODB-AUTHORITATIVE)
// ==========================================

router.get('/attendance', authenticateToken, requireRole(['super_admin', 'admin', 'teacher', 'parent', 'student']), async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'private, no-store, max-age=0');
  res.set('Vary', 'Cookie, Authorization');
  if (!ensureMongoReady(res)) return;
  try {
    const { date, class_name, section, student_id } = req.query;

    // Student object-level isolation: only own attendance
    if (req.user?.role === 'student') {
      const ownDoc = await getAuthenticatedStudentMongo(req.user);
      const ownIds = new Set<string>(
        [
          ownDoc?.record_id,
          ownDoc?._id ? ownDoc._id.toString() : '',
          ownDoc?.admission_no,
        ].filter(Boolean) as string[]
      );
      if (student_id && !ownIds.has(String(student_id))) {
        return res.status(403).json({ error: 'Access denied: You may only view your own attendance.' });
      }
      const docs = await AttendanceModel.find({
        student_id: { $in: Array.from(ownIds) },
        ...(date ? { date: String(date) } : {}),
      })
        .sort({ date: -1, _id: -1 })
        .lean();
      return res.json(docs.map(toAttendanceDto));
    }

    // Parent object-level isolation: only linked children
    if (req.user?.role === 'parent') {
      const parentStudentIds = await getLinkedStudentIdsForParent(req.user);
      let allowedIds = Array.from(parentStudentIds);
      if (student_id) {
        const targetChild = await findStudentByAnyId(String(student_id));
        const childIds = new Set<string>(
          [
            String(student_id),
            targetChild?.record_id,
            targetChild?._id ? targetChild._id.toString() : '',
            targetChild?.admission_no,
          ].filter(Boolean) as string[]
        );
        const isLinked = Boolean(targetChild) && Array.from(childIds).some(id => parentStudentIds.has(id));
        if (!isLinked) {
          return res.status(403).json({ error: 'Access denied: You may only view attendance for your linked child.' });
        }
        allowedIds = Array.from(childIds);
      }
      const docs = await AttendanceModel.find({
        student_id: { $in: allowedIds },
        ...(date ? { date: String(date) } : {}),
      })
        .sort({ date: -1, _id: -1 })
        .lean();
      return res.json(docs.map(toAttendanceDto));
    }

    // Teacher object-level isolation: only assigned classes
    if (req.user?.role === 'teacher') {
      const teacher = await getAuthenticatedTeacherMongo(req);
      if (!teacher) {
        return res.status(404).json({ error: 'Teacher profile is no longer active or linked.' });
      }
      const assignedClasses = teacher.classes || [];
      const teacherIds = teacher
        ? Array.from(new Set([teacher.id, req.user?.id].filter((id): id is string => Boolean(id))))
        : [];
      const assignmentScopes = await getTeacherAssignmentScopes(teacherIds);

      if (class_name) {
        if (!isClassAssignedToTeacher(assignedClasses, String(class_name))) {
          return res.status(403).json({ error: 'Access denied: You may only view attendance for your assigned classes.' });
        }
      }

      let studentAliasIds: Set<string> | null = null;
      if (student_id) {
        const st = await findStudentByAnyId(String(student_id));
        if (!st || !isTeacherAssignedToClassSection(
          assignedClasses, assignmentScopes, st.class_name, st.section || 'A'
        )) {
          return res.status(403).json({ error: 'Access denied: You may only view attendance for students in your assigned class section.' });
        }
        studentAliasIds = new Set<string>(
          [String(student_id), st.record_id, st._id ? st._id.toString() : '', st.admission_no].filter(Boolean) as string[]
        );
      }

      const docs = await AttendanceModel.find({
        ...(date ? { date: String(date) } : {}),
      })
        .sort({ date: -1, _id: -1 })
        .lean();

      let result = docs
        .map(toAttendanceDto)
        .filter(a => isTeacherAssignedToClassSection(
          assignedClasses, assignmentScopes, a.class_name, a.section || 'A'
        ));
      if (class_name) result = result.filter(a => a.class_name.toLowerCase() === String(class_name).toLowerCase());
      if (section) result = result.filter(a => a.section.toLowerCase() === String(section).toLowerCase());
      if (studentAliasIds) result = result.filter(a => studentAliasIds!.has(a.student_id));
      return res.json(result);
    }

    const rawStart = (req.query.startDate ?? req.query.from) as string | undefined;
    const rawEnd = (req.query.endDate ?? req.query.to) as string | undefined;
    const parsedStart = rawStart !== undefined ? parseIsoDateBound(rawStart, false) : null;
    const parsedEnd = rawEnd !== undefined ? parseIsoDateBound(rawEnd, true) : null;

    if (rawStart !== undefined && !parsedStart) {
      return res.status(400).json({ error: 'Invalid startDate/from date format. Expected YYYY-MM-DD.' });
    }
    if (rawEnd !== undefined && !parsedEnd) {
      return res.status(400).json({ error: 'Invalid endDate/to date format. Expected YYYY-MM-DD.' });
    }
    if (parsedStart && parsedEnd && parsedStart.getTime() > parsedEnd.getTime()) {
      return res.status(400).json({ error: 'startDate cannot be later than endDate.' });
    }

    let studentFilterIds: Set<string> | null = null;
    if (student_id) {
      const st = await findStudentByAnyId(String(student_id));
      studentFilterIds = new Set<string>(
        [String(student_id), st?.record_id, st?._id ? st._id.toString() : '', st?.admission_no].filter(Boolean) as string[]
      );
    }

    const docs = await AttendanceModel.find({
      ...(date ? { date: String(date) } : {}),
    })
      .sort({ date: -1, _id: -1 })
      .lean();

    let result = docs.map(toAttendanceDto);
    if (parsedStart) {
      result = result.filter(a => {
        const ts = new Date(`${a.date}T00:00:00.000Z`).getTime();
        return !isNaN(ts) && ts >= parsedStart.getTime();
      });
    }
    if (parsedEnd) {
      result = result.filter(a => {
        const ts = new Date(`${a.date}T00:00:00.000Z`).getTime();
        return !isNaN(ts) && ts <= parsedEnd.getTime();
      });
    }
    if (class_name) result = result.filter(a => a.class_name.toLowerCase() === String(class_name).toLowerCase());
    if (section) result = result.filter(a => a.section.toLowerCase() === String(section).toLowerCase());
    if (studentFilterIds) result = result.filter(a => studentFilterIds!.has(a.student_id));
    if (req.query.teacher || req.query.marked_by) {
      const t = String(req.query.teacher || req.query.marked_by).toLowerCase();
      result = result.filter(a => (a.marked_by || '').toLowerCase().includes(t));
    }
    if (req.query.status) {
      result = result.filter(a => a.status.toLowerCase() === String(req.query.status).toLowerCase());