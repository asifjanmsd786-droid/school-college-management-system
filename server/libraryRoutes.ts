import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import { randomUUID } from 'node:crypto';
import { authenticateToken, requireRole, type AuthenticatedRequest } from './auth.ts';
import { AuditLogModel } from './models/AuditLog.ts';
import { LibraryBookModel, LibraryLoanModel } from './models/Library.ts';
import { StudentModel } from './models/Student.ts';

export const libraryRouter = express.Router();
libraryRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
libraryRouter.use(authenticateToken, requireRole(['super_admin', 'admin']));

type JsonBody = Record<string, unknown>;

class LibraryOperationError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'LibraryOperationError';
  }
}

function bodyOf(req: AuthenticatedRequest): JsonBody {
  return req.body && typeof req.body === 'object' ? req.body as JsonBody : {};
}

function clean(value: unknown, maxLength = 160): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function schoolToday(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const values = new Map(parts.map(part => [part.type, part.value]));
  return `${values.get('year')}-${values.get('month')}-${values.get('day')}`;
}

function makeId(prefix: string): string {
  return `${prefix}_${randomUUID()}`;
}

function dbReady(res: Response): boolean {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Library service is unavailable because the database is offline. No changes were saved.' });
  return false;
}

function errorCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = error.code;
  return typeof code === 'number' ? code : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '';
}

function respondWithFailure(res: Response, error: unknown, fallback: string) {
  if (error instanceof LibraryOperationError) {
    return res.status(error.status).json({ error: error.message });
  }
  if (errorCode(error) === 11000) {
    return res.status(409).json({ error: 'This library record already exists.' });
  }
  const message = errorMessage(error);
  if (/Transaction numbers are only allowed|replica set|mongos/i.test(message)) {
    return res.status(503).json({ error: 'Library writes require MongoDB transaction support. No changes were committed.' });
  }
  return res.status(500).json({ error: fallback });
}

async function writeAudit(
  session: ClientSession,
  req: AuthenticatedRequest,
  action: string,
  targetType: string,
  targetId: string,
  details: string
): Promise<void> {
  await AuditLogModel.create([{
    user_id: req.user?.id || 'unknown',
    user_name: req.user?.name || 'Administrator',
    user_role: req.user?.role || 'admin',
    action,
    target_type: targetType,
    target_id: targetId,
    details,
    timestamp: new Date().toISOString(),
  }], { session });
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
  const body = bodyOf(req);
  const title = clean(body.title, 180);
  const author = clean(body.author, 120);
  const category = clean(body.category, 80);
  const isbn = clean(body.isbn, 40);
  const publisher = clean(body.publisher, 120);
  const shelfLocation = clean(body.shelf_location, 60);
  const copies = Number(body.total_copies);
  if (!title || !author || !category || !Number.isInteger(copies) || copies < 1 || copies > 100000) {
    return res.status(400).json({ error: 'Book title, author, category and a valid copy count (at least 1) are required.' });
  }

  const session = await mongoose.startSession();
  const bookId = makeId('book');
  try {
    let responseBook: Record<string, unknown> = {};
    await session.withTransaction(async () => {
      if (isbn) {
        const duplicate = await LibraryBookModel.findOne({ isbn }).session(session).select('_id').lean();
        if (duplicate) throw new LibraryOperationError(409, 'A book with this ISBN already exists in the catalogue.');
      }
      const [created] = await LibraryBookModel.create([{
        book_id: bookId, title, author, category, isbn, publisher, shelf_location: shelfLocation,
        total_copies: copies, available_copies: copies, active: true,
      }], { session });
      responseBook = created.toObject() as unknown as Record<string, unknown>;
      await writeAudit(session, req, 'LIBRARY_BOOK_CREATED', 'LibraryBook', bookId, `Added "${title}" (${copies} copies) to the library catalogue.`);
    });
    return res.status(201).json({ ...responseBook, id: bookId });
  } catch (error: unknown) {
    return respondWithFailure(res, error, 'Unable to create library book. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

libraryRouter.patch('/books/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const body = bodyOf(req);
  const session = await mongoose.startSession();
  try {
    let responseBook: Record<string, unknown> | null = null;
    await session.withTransaction(async () => {
      const book = await LibraryBookModel.findOne({ book_id: req.params.id, active: true }).session(session);
      if (!book) throw new LibraryOperationError(404, 'Book not found.');

      const updates: Record<string, unknown> = {};
      if (body.title !== undefined) updates.title = clean(body.title, 180);
      if (body.author !== undefined) updates.author = clean(body.author, 120);
      if (body.category !== undefined) updates.category = clean(body.category, 80);
      if (body.isbn !== undefined) updates.isbn = clean(body.isbn, 40);
      if (body.publisher !== undefined) updates.publisher = clean(body.publisher, 120);
      if (body.shelf_location !== undefined) updates.shelf_location = clean(body.shelf_location, 60);

      if (updates.isbn) {
        const duplicate = await LibraryBookModel.findOne({
          isbn: updates.isbn,
          book_id: { $ne: book.book_id },
        }).session(session).select('_id').lean();
        if (duplicate) throw new LibraryOperationError(409, 'A book with this ISBN already exists in the catalogue.');
      }
      for (const field of ['title', 'author', 'category'] as const) {
        if (field in updates && !updates[field]) throw new LibraryOperationError(400, `Book ${field} cannot be empty.`);
      }

      if (body.total_copies !== undefined) {
        const copies = Number(body.total_copies);
        const issuedCopies = book.total_copies - book.available_copies;
        if (!Number.isInteger(copies) || copies < 1 || copies < issuedCopies || copies > 100000) {
          throw new LibraryOperationError(400, `Total copies cannot be lower than the ${issuedCopies} copies currently issued.`);
        }
        updates.total_copies = copies;
        updates.available_copies = copies - issuedCopies;
      }

      book.set(updates);
      await book.save({ session });
      responseBook = book.toObject() as unknown as Record<string, unknown>;
      await writeAudit(session, req, 'LIBRARY_BOOK_UPDATED', 'LibraryBook', book.book_id, `Updated catalogue details for "${book.title}".`);
    });
    return res.json(Object.assign({}, responseBook, { id: req.params.id }));
  } catch (error: unknown) {
    return respondWithFailure(res, error, 'Unable to update book. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

libraryRouter.delete('/books/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const book = await LibraryBookModel.findOne({ book_id: req.params.id, active: true }).session(session);
      if (!book) throw new LibraryOperationError(404, 'Book not found.');
      if (book.available_copies !== book.total_copies) {
        throw new LibraryOperationError(409, 'This book has issued copies. Receive all copies before archiving it.');
      }
      book.active = false;
      await book.save({ session });
      await writeAudit(session, req, 'LIBRARY_BOOK_ARCHIVED', 'LibraryBook', book.book_id, `Archived "${book.title}" from the active catalogue.`);
    });
    return res.json({ success: true, message: 'Book archived from the active catalogue.' });
  } catch (error: unknown) {
    return respondWithFailure(res, error, 'Unable to archive book. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

libraryRouter.get('/loans', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  try {
    const requestedStatus = req.query.status === undefined ? 'All' : String(req.query.status);
    if (!['All', 'Issued', 'Returned', 'Overdue'].includes(requestedStatus)) {
      return res.status(400).json({ error: 'Status must be All, Issued, Overdue or Returned.' });
    }
    const today = schoolToday();
    const filter: Record<string, unknown> = {};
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
      ...row,
      id: row.loan_id,
      display_status: row.status === 'Returned' ? 'Returned' : row.due_date < today ? 'Overdue' : 'Issued',
    })));
  } catch {
    return res.status(500).json({ error: 'Unable to load library issue records.' });
  }
});

libraryRouter.post('/loans', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const body = bodyOf(req);
  const bookId = clean(body.book_id, 100);
  const studentId = clean(body.student_id, 100);
  const dueDate = clean(body.due_date, 10);
  if (!bookId || !studentId || !isValidDate(dueDate)) {
    return res.status(400).json({ error: 'Select a book, select a student and provide a valid due date.' });
  }
  const today = schoolToday();
  if (dueDate < today) return res.status(400).json({ error: 'Due date cannot be earlier than today.' });

  const session = await mongoose.startSession();
  const loanId = makeId('loan');
  try {
    let responseLoan: Record<string, unknown> = {};
    await session.withTransaction(async () => {
      const student = await StudentModel.findOne({ record_id: studentId }).session(session).lean();
      if (!student || !student.record_id) {
        throw new LibraryOperationError(404, 'Student record not found. Select the student using the official student ID.');
      }
      if (student.academic_status !== 'Active') {
        throw new LibraryOperationError(400, 'Books can only be issued to currently active students.');
      }

      const activeLoan = await LibraryLoanModel.findOne({
        book_id: bookId,
        student_id: student.record_id,
        status: 'Issued',
      }).session(session).select('_id').lean();
      if (activeLoan) throw new LibraryOperationError(409, 'This student already has an active issue for this book.');

      const book = await LibraryBookModel.findOneAndUpdate(
        { book_id: bookId, active: true, available_copies: { $gt: 0 } },
        { $inc: { available_copies: -1 } },
        { returnDocument: 'after', session },
      ).lean();
      if (!book) throw new LibraryOperationError(409, 'Book is unavailable or all copies are currently issued.');

      const [created] = await LibraryLoanModel.create([{
        loan_id: loanId,
        book_id: bookId,
        book_title: book.title,
        student_id: student.record_id,
        student_name: student.full_name,
        admission_no: student.admission_no,
        class_name: student.class_name,
        section: student.section,
        issued_at: today,
        due_date: dueDate,
        status: 'Issued',
        issued_by: req.user?.id || 'unknown',
        issued_by_name: req.user?.name || 'Administrator',
      }], { session });
      responseLoan = created.toObject() as unknown as Record<string, unknown>;
      await writeAudit(
        session, req, 'LIBRARY_BOOK_ISSUED', 'LibraryLoan', loanId,
        `Issued "${book.title}" to ${student.full_name}; due ${dueDate}.`
      );
    });
    return res.status(201).json({ ...responseLoan, id: loanId });
  } catch (error: unknown) {
    return respondWithFailure(res, error, 'Unable to issue this book. No changes were committed.');
  } finally {
    await session.endSession();
  }
});

libraryRouter.post('/loans/:id/return', async (req: AuthenticatedRequest, res: Response) => {
  if (!dbReady(res)) return;
  const today = schoolToday();
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const loan = await LibraryLoanModel.findOneAndUpdate(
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
      if (!stock) {
        throw new LibraryOperationError(409, 'Book stock could not be reconciled. The return was not recorded; contact the administrator.');
      }
      await writeAudit(
        session, req, 'LIBRARY_BOOK_RETURNED', 'LibraryLoan', loan.loan_id,
        `Returned "${loan.book_title}" from ${loan.student_name}.`
      );
    });
    return res.json({ success: true, message: 'Book returned and available stock updated.' });
  } catch (error: unknown) {
    return respondWithFailure(res, error, 'Unable to complete book return. No changes were committed.');
  } finally {
    await session.endSession();
  }
});
