import express, { type Response } from 'express';
import mongoose from 'mongoose';
import { authenticateToken, requireRole, type AuthenticatedRequest } from './auth.ts';
import { StudentModel, LibraryLoanModel, TransportAssignmentModel } from './models/index.ts';

export const studentResourcesRouter = express.Router();
studentResourcesRouter.use(authenticateToken, requireRole(['student', 'parent']));

studentResourcesRouter.get('/', async (req: AuthenticatedRequest, res: Response) => {
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({ error: 'Student resources are temporarily unavailable.' });
  }

  const user = req.user;
  if (!user) return res.status(401).json({ error: 'Authentication required.' });

  try {
    const ownershipFilters: Record<string, unknown>[] = [];
    if (user.role === 'student') {
      ownershipFilters.push({ user_id: user.id });
    } else {
      ownershipFilters.push({ parent_user_id: user.id });
      const linkedIds = Array.isArray(user.linked_student_ids)
        ? user.linked_student_ids.map(value => String(value).trim()).filter(Boolean).slice(0, 20)
        : [];
      for (const linkedId of linkedIds) {
        ownershipFilters.push({ record_id: linkedId });
        if (mongoose.Types.ObjectId.isValid(linkedId)) ownershipFilters.push({ _id: linkedId });
      }
    }

    if (!ownershipFilters.length) {
      return res.json({ students: [], loans: [], transport: [] });
    }

    const students = await StudentModel.find({ $or: ownershipFilters }).select(
      'record_id admission_no full_name class_name section academic_status user_id parent_user_id'
    ).limit(20).lean();

    const studentIds = students.flatMap(student => [
      String(student.record_id || ''),
      String(student._id || ''),
    ]).filter(Boolean);
    if (!studentIds.length) return res.json({ students: [], loans: [], transport: [] });

    const [loans, transport] = await Promise.all([
      LibraryLoanModel.find({ student_id: { $in: studentIds } })
        .select('loan_id book_title issued_at due_date returned_at status')
        .sort({ issued_at: -1 }).limit(100).lean(),
      TransportAssignmentModel.find({ student_id: { $in: studentIds }, status: 'Active' })
        .select('assignment_id route_name pickup_point status')
        .sort({ created_at: -1 }).limit(20).lean(),
    ]);

    return res.json({
      students: students.map(student => ({
        id: String(student.record_id || student._id),
        full_name: student.full_name,
        admission_no: student.admission_no,
        class_name: student.class_name,
        section: student.section,
        academic_status: student.academic_status,
      })),
      loans,
      transport,
    });
  } catch {
    return res.status(500).json({ error: 'Unable to load your library and transport records.' });
  }
});
