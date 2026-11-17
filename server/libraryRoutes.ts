import express, { type Response } from 'express';
import mongoose from 'mongoose';
import { authenticateToken, requireRole, type AuthenticatedRequest } from './auth.ts';
import { LibraryBookModel, LibraryLoanModel, StudentModel, AuditLogModel } from './models/index.ts';

export const libraryRouter = express.Router();
libraryRouter.use(authenticateToken, requireRole(['super_admin', 'admin']));

const clean = (value: unknown, max = 160) => String(value ?? '').trim().slice(0, max);
const validDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
const makeId = (prefix: string) => `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

function dbReady(res: Response) {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Library service is unavailable because the database is offline. No changes were saved.' });
  return false;
}

async function writeAudit(req: AuthenticatedRequest, action: string, targetType: string, targetId: string, details: string) {
  await AuditLogModel.create({
    user_id: req.user?.id || 'unknown',
    user_name: req.user?.name || 'Administrator',
    user_role: req.user?.role || 'admin',
    action, target_type: targetType, target_id: targetId, details,
    timestamp: new Date().toISOString(),
  });
}

libraryRouter.get('/books', async (_req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const books = await LibraryBookModel.find({ active: true }).sort({ title: 1 }).limit(2000).lean();
    return res.json(books.map(book => ({ ...book, id: book.book_id })));
  } catch {
    return res.status(500).json({ error: 'Unable to load library books.' });
  }
});

libraryRouter.post('/books', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const title = clean(req.body?.title, 180);
    const author = clean(req.body?.author, 120);
    const category = clean(req.body?.category, 80);
    const isbn = clean(req.body?.isbn, 40);
    const publisher = clean(req.body?.publisher, 120);
    const shelf = clean(req.body?.shelf_location, 60);
    const copies = Number(req.body?.total_copies);
    if (!title || !author || !category || !Number.isInteger(copies) || copies < 1 || copies > 100000) {
      return res.status(400).json({ error: 'Book title, author, category and a valid copy count (at least 1) are required.' });
    }
    if (isbn && await LibraryBookModel.exists({ isbn, active: true })) {
      return res.status(409).json({ error: 'A book with this ISBN already exists in the catalogue.' });
    }
    const bookId = makeId('book');
    const book = await LibraryBookModel.create({
      book_id: bookId, title, author, category, isbn, publisher, shelf_location: shelf,
      total_copies: copies, available_copies: copies, active: true,
    });
    await writeAudit(req, 'LIBRARY_BOOK_CREATED', 'LibraryBook', bookId, `Added "${title}" (${copies} copies) to the library catalogue.`);
    return res.status(201).json({ ...book.toObject(), id: bookId });
  } catch (err: any) {
    return res.status(err?.code === 11000 ? 409 : 500).json({ error: err?.code === 11000 ? 'This book record already exists.' : 'Unable to create library book.' });
  }
});

libraryRouter.patch('/books/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const book = await LibraryBookModel.findOne({ book_id: req.params.id, active: true });
    if (!book) return res.status(404).json({ error: 'Book not found.' });
    const updates: Record<string, any> = {};
    if (req.body?.title !== undefined) updates.title = clean(req.body.title, 180);
    if (req.body?.author !== undefined) updates.author = clean(req.body.author, 120);
    if (req.body?.category !== undefined) updates.category = clean(req.body.category, 80);
    if (req.body?.isbn !== undefined) updates.isbn = clean(req.body.isbn, 40);
    if (req.body?.publisher !== undefined) updates.publisher = clean(req.body.publisher, 120);
    if (req.body?.shelf_location !== undefined) updates.shelf_location = clean(req.body.shelf_location, 60);
    if (updates.title !== undefined && !updates.title) return res.status(400).json({ error: 'Book title cannot be empty.' });
    if (updates.author !== undefined && !updates.author) return res.status(400).json({ error: 'Book author cannot be empty.' });
    if (updates.category !== undefined && !updates.category) return res.status(400).json({ error: 'Book category cannot be empty.' });
    if (req.body?.total_copies !== undefined) {
      const copies = Number(req.body.total_copies);
      const issued = book.total_copies - book.available_copies;
      if (!Number.isInteger(copies) || copies < issued || copies > 100000) {
        return res.status(400).json({ error: `Total copies cannot be lower than the ${issued} copies currently issued.` });
      }
      updates.total_copies = copies;
      updates.available_copies = copies - issued;
    }
    Object.assign(book, updates);
    await book.save();
    await writeAudit(req, 'LIBRARY_BOOK_UPDATED', 'LibraryBook', book.book_id, `Updated catalogue details for "${book.title}".`);
    return res.json({ ...book.toObject(), id: book.book_id });
  } catch (err: any) {
    return res.status(err?.code === 11000 ? 409 : 400).json({ error: 'Unable to update book. Check ISBN and supplied values.' });
  }
});

libraryRouter.delete('/books/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const book = await LibraryBookModel.findOne({ book_id: req.params.id, active: true });
    if (!book) return res.status(404).json({ error: 'Book not found.' });
    if (book.available_copies !== book.total_copies) {
      return res.status(409).json({ error: 'This book has issued copies. Receive all copies before archiving it.' });
    }
    book.active = false;
    await book.save();
    await writeAudit(req, 'LIBRARY_BOOK_ARCHIVED', 'LibraryBook', book.book_id, `Archived "${book.title}" from the active catalogue.`);
    return res.json({ success: true, message: 'Book archived from the active catalogue.' });
  } catch {
    return res.status(500).json({ error: 'Unable to archive book.' });
  }
});

libraryRouter.get('/loans', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const filter: Record<string, any> = {};
    if (req.query.status === 'Issued' || req.query.status === 'Returned') filter.status = req.query.status;
    const rows = await LibraryLoanModel.find(filter).sort({ created_at: -1 }).limit(3000).lean();
    const today = new Date().toISOString().slice(0, 10);
    return res.json(rows.map(row => ({
      ...row, id: row.loan_id,
      display_status: row.status === 'Returned' ? 'Returned' : row.due_date < today ? 'Overdue' : 'Issued',
    })));
  } catch {
    return res.status(500).json({ error: 'Unable to load library issue records.' });
  }
});

libraryRouter.post('/loans', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  let reservedBookId = '';
  try {
    const bookId = clean(req.body?.book_id, 100);
    const studentId = clean(req.body?.student_id, 100);
    const dueDate = clean(req.body?.due_date, 10);
    if (!bookId || !studentId || !validDate(dueDate)) {
      return res.status(400).json({ error: 'Select a book, select a student and provide a valid due date.' });
    }
    const today = new Date().toISOString().slice(0, 10);
    if (dueDate < today) return res.status(400).json({ error: 'Due date cannot be earlier than today.' });
    const book = await LibraryBookModel.findOneAndUpdate(
      { book_id: bookId, active: true, available_copies: { $gt: 0 } },
      { $inc: { available_copies: -1 } },
      { returnDocument: 'after' }
    ).lean();
    if (!book) return res.status(409).json({ error: 'Book is unavailable or all copies are currently issued.' });
    reservedBookId = bookId;

    const studentClauses: Record<string, any>[] = [{ record_id: studentId }];
    if (mongoose.Types.ObjectId.isValid(studentId) && /^[a-fA-F0-9]{24}$/.test(studentId)) {
      studentClauses.push({ _id: new mongoose.Types.ObjectId(studentId) });
    }
    const student = await StudentModel.findOne({ $or: studentClauses }).lean();
    if (!student) {
      await LibraryBookModel.updateOne({ book_id: bookId }, { $inc: { available_copies: 1 } });
      reservedBookId = '';
      return res.status(404).json({ error: 'Student record not found. Refresh the student list and try again.' });
    }
    if (student.academic_status !== 'Active') {
      await LibraryBookModel.updateOne({ book_id: bookId }, { $inc: { available_copies: 1 } });
      reservedBookId = '';
      return res.status(400).json({ error: 'Books can only be issued to currently active students.' });
    }
    const canonicalStudentId = String(student.record_id || student._id || studentId);
    const activeLoan = await LibraryLoanModel.exists({ book_id: bookId, student_id: canonicalStudentId, status: 'Issued' });
    if (activeLoan) {
      await LibraryBookModel.updateOne({ book_id: bookId }, { $inc: { available_copies: 1 } });
      reservedBookId = '';
      return res.status(409).json({ error: 'This student already has an active issue for this book.' });
    }
    const loanId = makeId('loan');
    const issuedAt = today;
    const loan = await LibraryLoanModel.create({
      loan_id: loanId, book_id: bookId, book_title: book.title,
      student_id: canonicalStudentId,
      student_name: student.full_name || student.name || 'Student',
      admission_no: student.admission_no || '',
      class_name: student.class_name || '',
      section: student.section || '',
      issued_at: issuedAt, due_date: dueDate, status: 'Issued',
      issued_by: req.user?.id || 'unknown',
      issued_by_name: req.user?.name || 'Administrator',
    });
    reservedBookId = '';
    await writeAudit(req, 'LIBRARY_BOOK_ISSUED', 'LibraryLoan', loanId, `Issued "${book.title}" to ${student.full_name || student.name || 'student'}; due ${dueDate}.`);
    return res.status(201).json({ ...loan.toObject(), id: loanId });
  } catch (err: any) {
    if (reservedBookId) await LibraryBookModel.updateOne({ book_id: reservedBookId }, { $inc: { available_copies: 1 } }).catch(() => undefined);
    return res.status(err?.code === 11000 ? 409 : 500).json({ error: err?.code === 11000 ? 'Duplicate issue record.' : 'Unable to issue this book.' });
  }
});

libraryRouter.post('/loans/:id/return', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const today = new Date().toISOString().slice(0, 10);
    const loan = await LibraryLoanModel.findOneAndUpdate(
      { loan_id: req.params.id, status: 'Issued' },
      { $set: { status: 'Returned', returned_at: today } },
      { returnDocument: 'after' }
    ).lean();
    if (!loan) return res.status(404).json({ error: 'Active issue record not found or book has already been returned.' });
    const stock = await LibraryBookModel.updateOne(
      { book_id: loan.book_id, $expr: { $lt: ['$available_copies', '$total_copies'] } },
      { $inc: { available_copies: 1 } }
    );
    if (stock.modifiedCount !== 1) {
      await LibraryLoanModel.updateOne({ loan_id: loan.loan_id, status: 'Returned' }, { $set: { status: 'Issued', returned_at: null } });
      return res.status(409).json({ error: 'Book stock could not be reconciled. The return was not recorded; contact the administrator.' });
    }
    await writeAudit(req, 'LIBRARY_BOOK_RETURNED', 'LibraryLoan', loan.loan_id, `Returned "${loan.book_title}" from ${loan.student_name}.`);
    return res.json({ success: true, message: 'Book returned and available stock updated.' });
  } catch {
    return res.status(500).json({ error: 'Unable to complete book return.' });
  }
});
