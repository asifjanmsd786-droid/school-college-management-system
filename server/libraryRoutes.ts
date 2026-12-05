import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import { authenticateToken, requireRole, type AuthenticatedRequest } from './auth.ts';
import { LibraryBookModel, LibraryLoanModel, StudentModel, AuditLogModel } from './models/index.ts';

export const libraryRouter = express.Router();
libraryRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
libraryRouter.use(authenticateToken, requireRole(['super_admin', 'admin']));

const clean = (value: unknown, max = 160) => String(value ?? '').trim().slice(0, max);
const validDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
const makeId = (prefix: string) => `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const schoolToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());

class LibraryOperationError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function dbReady(res: Response) {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Library service is unavailable because the database is offline. No changes were saved.' });
  return false;
}

// Catalogue changes, copy reservations, loans and audit events commit together.
async function writeAudit(session: ClientSession, req: AuthenticatedRequest, action: string, targetType: string, targetId: string, details: string) {
  await AuditLogModel.create([{
    user_id: req.user?.id || 'unknown',
    user_name: req.user?.name || 'Administrator',
    user_role: req.user?.role || 'admin',
    action, target_type: targetType, target_id: targetId, details,
    timestamp: new Date().toISOString(),
  }], { session });
}

function failure(res: Response, err: any, fallback: string) {
  const status = err instanceof LibraryOperationError ? err.status : err?.code === 11000 ? 409 : 500;
  const message = err instanceof LibraryOperationError ? err.message : err?.code === 11000 ? 'This library record already exists.' : fallback;
  return res.status(status).json({ error: message });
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
  const session = await mongoose.startSession();
  try {
    const bookId = makeId('book');
    let book: any;
    await session.withTransaction(async () => {
      if (isbn) {
        const duplicate = await LibraryBookModel.findOne({ isbn }).session(session).select('_id').lean();
        if (duplicate) throw new LibraryOperationError(409, 'A book with this ISBN already exists in the catalogue.');
      }
      const created = await LibraryBookModel.create([{
        book_id: bookId, title, author, category, isbn, publisher, shelf_location: shelf,
        total_copies: copies, available_copies: copies, active: true,
      }], { session });
      book = created[0];
      await writeAudit(session, req, 'LIBRARY_BOOK_CREATED', 'LibraryBook', bookId, `Added "${title}" (${copies} copies) to the library catalogue.`);
    });
    return res.status(201).json({ ...book.toObject(), id: bookId });
  } catch (err: any) {
    return failure(res, err, 'Unable to create library book. No changes were committed.');
  } finally { await session.endSession(); }
});

libraryRouter.patch('/books/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const session = await mongoose.startSession();
  try {
    let book: any = null;
    await session.withTransaction(async () => {
      book = await LibraryBookModel.findOne({ book_id: req.params.id, active: true }).session(session);
      if (!book) throw new LibraryOperationError(404, 'Book not found.');
      const updates: Record<string, any> = {};
      if (req.body?.title !== undefined) updates.title = clean(req.body.title, 180);
      if (req.body?.author !== undefined) updates.author = clean(req.body.author, 120);
      if (req.body?.category !== undefined) updates.category = clean(req.body.category, 80);
      if (req.body?.isbn !== undefined) updates.isbn = clean(req.body.isbn, 40);
      if (updates.isbn) {
        const duplicateIsbn = await LibraryBookModel.findOne({ isbn: updates.isbn, book_id: { $ne: book.book_id } }).session(session).select('_id').lean();
        if (duplicateIsbn) throw new LibraryOperationError(409, 'A book with this ISBN already exists in the catalogue.');
      }
      if (req.body?.publisher !== undefined) updates.publisher = clean(req.body.publisher, 120);
      if (req.body?.shelf_location !== undefined) updates.shelf_location = clean(req.body.shelf_location, 60);
      if (updates.title !== undefined && !updates.title) throw new LibraryOperationError(400, 'Book title cannot be empty.');
      if (updates.author !== undefined && !updates.author) throw new LibraryOperationError(400, 'Book author cannot be empty.');
      if (updates.category !== undefined && !updates.category) throw new LibraryOperationError(400, 'Book category cannot be empty.');
      if (req.body?.total_copies !== undefined) {
        const copies = Number(req.body.total_copies);
        const issued = book.total_copies - book.available_copies;
        if (!Number.isInteger(copies) || copies < 1 || copies < issued || copies > 100000) {
          throw new LibraryOperationError(400, `Total copies cannot be lower than the ${issued} copies currently issued.`);
        }
        updates.total_copies = copies;
        updates.available_copies = copies - issued;
      }
      Object.assign(book, updates);
      await book.save({ session });
      await writeAudit(session, req, 'LIBRARY_BOOK_UPDATED', 'LibraryBook', book.book_id, `Updated catalogue details for "${book.title}".`);
    });
    return res.json({ ...book.toObject(), id: book.book_id });
  } catch (err: any) {
    return failure(res, err, 'Unable to update book. No changes were committed.');
  } finally { await session.endSession(); }
});

libraryRouter.delete('/books/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const session = await mongoose.startSession();
  try {
    let book: any = null;
    await session.withTransaction(async () => {
      book = await LibraryBookModel.findOne({ book_id: req.params.id, active: true }).session(session);
      if (!book) throw new LibraryOperationError(404, 'Book not found.');
      if (book.available_copies !== book.total_copies) {
        throw new LibraryOperationError(409, 'This book has issued copies. Receive all copies before archiving it.');
      }
      book.active = false;
      await book.save({ session });
      await writeAudit(session, req, 'LIBRARY_BOOK_ARCHIVED', 'LibraryBook', book.book_id, `Archived "${book.title}" from the active catalogue.`);
    });
    return res.json({ success: true, message: 'Book archived from the active catalogue.' });
  } catch (err: any) {
    return failure(res, err, 'Unable to archive book. No changes were committed.');
  } finally { await session.endSession(); }
});

libraryRouter.get('/loans', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const requestedStatus = req.query.status === undefined ? 'All' : String(req.query.status);
    if (!['All', 'Issued', 'Returned', 'Overdue'].includes(requestedStatus)) {
      return res.status(400).json({ error: 'Status must be All, Issued, Overdue or Returned.' });
    }
    const today = schoolToday();
    const filter: Record<string, any> = {};
    if (requestedStatus === 'Returned') filter.status = 'Returned';
    if (requestedStatus === 'Issued') {
      filter.status = 'Issued';
      filter.due_date = { $gte: today };
    }
    if (requestedStatus === 'Overdue') {
      filter.status = 'Issued';
      filter.due_date = { $lt: today };
    }
    const rows = await LibraryLoanModel.find(filter).sort({ created_at: -1 }).limit(3000).lean();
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
  const bookId = clean(req.body?.book_id, 100);
  const studentId = clean(req.body?.student_id, 100);
  const dueDate = clean(req.body?.due_date, 10);
  if (!bookId || !studentId || !validDate(dueDate)) {
    return res.status(400).json({ error: 'Select a book, select a student and provide a valid due date.' });
  }
  const today = schoolToday();
  if (dueDate < today) return res.status(400).json({ error: 'Due date cannot be earlier than today.' });
  const session = await mongoose.startSession();
  try {
    let loan: any;
    await session.withTransaction(async () => {
      const book = await LibraryBookModel.findOneAndUpdate(
        { book_id: bookId, active: true, available_copies: { $gt: 0 } },
        { $inc: { available_copies: -1 } },
        { returnDocument: 'after', session },
      ).lean();
      if (!book) throw new LibraryOperationError(409, 'Book is unavailable or all copies are currently issued.');

      const studentClauses: Record<string, any>[] = [{ record_id: studentId }];
      if (mongoose.Types.ObjectId.isValid(studentId) && /^[a-fA-F0-9]{24}$/.test(studentId)) {
        studentClauses.push({ _id: new mongoose.Types.ObjectId(studentId) });
      }
      const student = await StudentModel.findOne({ $or: studentClauses }).session(session).lean();
      if (!student) throw new LibraryOperationError(404, 'Student record not found. Refresh the student list and try again.');
      if (String(student.academic_status || '').trim().toLowerCase() !== 'active') {
        throw new LibraryOperationError(400, 'Books can only be issued to currently active students.');
      }
      const canonicalStudentId = String(student.record_id || student._id || studentId);
      const activeLoan = await LibraryLoanModel.findOne({ book_id: bookId, student_id: canonicalStudentId, status: 'Issued' })
        .session(session).select('_id').lean();
      if (activeLoan) throw new LibraryOperationError(409, 'This student already has an active issue for this book.');

      const loanId = makeId('loan');
      const issuedAt = today;
      const created = await LibraryLoanModel.create([{
        loan_id: loanId, book_id: bookId, book_title: book.title,
        student_id: canonicalStudentId,
        student_name: student.full_name || student.name || 'Student',
        admission_no: student.admission_no || '',
        class_name: student.class_name || '',
        section: student.section || '',
        issued_at: issuedAt, due_date: dueDate, status: 'Issued',
        issued_by: req.user?.id || 'unknown',
        issued_by_name: req.user?.name || 'Administrator',
      }], { session });
      loan = created[0];
      await writeAudit(session, req, 'LIBRARY_BOOK_ISSUED', 'LibraryLoan', loanId, `Issued "${book.title}" to ${student.full_name || student.name || 'student'}; due ${dueDate}.`);
    });
    return res.status(201).json({ ...loan.toObject(), id: loan.loan_id });
  } catch (err: any) {
    return failure(res, err, 'Unable to issue this book. No changes were committed.');
  } finally { await session.endSession(); }
});

libraryRouter.post('/loans/:id/return', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const today = schoolToday();
  const session = await mongoose.startSession();
  try {
    let loan: any = null;
    await session.withTransaction(async () => {
      loan = await LibraryLoanModel.findOneAndUpdate(
        { loan_id: req.params.id, status: 'Issued' },
        { $set: { status: 'Returned', returned_at: today } },
        { returnDocument: 'after', session },
      ).lean();
      if (!loan) throw new LibraryOperationError(404, 'Active issue record not found or book has already been returned.');
      const stock = await LibraryBookModel.findOneAndUpdate(
        { book_id: loan.book_id, $expr: { $lt: ['$available_copies', '$total_copies'] } },
        { $inc: { available_copies: 1 } },
        { returnDocument: 'after', session },
      ).lean();
      if (!stock) throw new LibraryOperationError(409, 'Book stock could not be reconciled. The return was not recorded; contact the administrator.');
      await writeAudit(session, req, 'LIBRARY_BOOK_RETURNED', 'LibraryLoan', loan.loan_id, `Returned "${loan.book_title}" from ${loan.student_name}.`);
    });
    return res.json({ success: true, message: 'Book returned and available stock updated.' });
  } catch (err: any) {
    return failure(res, err, 'Unable to complete book return. No changes were committed.');
  } finally { await session.endSession(); }
});
