import mongoose, { Schema, type Document } from 'mongoose';

export interface ILibraryBook extends Document {
  book_id: string;
  title: string;
  author: string;
  isbn: string;
  category: string;
  publisher: string;
  shelf_location: string;
  total_copies: number;
  available_copies: number;
  active: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface ILibraryLoan extends Document {
  loan_id: string;
  book_id: string;
  book_title: string;
  student_id: string;
  student_name: string;
  admission_no: string;
  class_name: string;
  section: string;
  issued_at: string;
  due_date: string;
  returned_at?: string;
  status: 'Issued' | 'Returned';
  issued_by: string;
  issued_by_name: string;
  created_at: Date;
  updated_at: Date;
}

const LibraryBookSchema = new Schema<ILibraryBook>({
  book_id: { type: String, required: true, unique: true, trim: true, index: true },
  title: { type: String, required: true, trim: true, maxlength: 180 },
  author: { type: String, required: true, trim: true, maxlength: 120 },
  isbn: { type: String, trim: true, maxlength: 40, default: '' },
  category: { type: String, required: true, trim: true, maxlength: 80 },
  publisher: { type: String, trim: true, maxlength: 120, default: '' },
  shelf_location: { type: String, trim: true, maxlength: 60, default: '' },
  total_copies: { type: Number, required: true, min: 1, max: 100000 },
  available_copies: { type: Number, required: true, min: 0, max: 100000 },
  active: { type: Boolean, default: true, index: true },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });

LibraryBookSchema.index({ title: 1, author: 1 });
LibraryBookSchema.index({ isbn: 1 }, { unique: true, partialFilterExpression: { isbn: { $type: 'string', $gt: '' } } });

const LibraryLoanSchema = new Schema<ILibraryLoan>({
  loan_id: { type: String, required: true, unique: true, trim: true, index: true },
  book_id: { type: String, required: true, index: true },
  book_title: { type: String, required: true, trim: true },
  student_id: { type: String, required: true, index: true },
  student_name: { type: String, required: true, trim: true },
  admission_no: { type: String, default: '' },
  class_name: { type: String, default: '' },
  section: { type: String, default: '' },
  issued_at: { type: String, required: true },
  due_date: { type: String, required: true },
  returned_at: { type: String },
  status: { type: String, enum: ['Issued', 'Returned'], default: 'Issued', index: true },
  issued_by: { type: String, required: true },
  issued_by_name: { type: String, required: true },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });

LibraryLoanSchema.index({ student_id: 1, status: 1, due_date: 1 });
LibraryLoanSchema.index({ book_id: 1, status: 1 });
LibraryLoanSchema.index({ book_id: 1, student_id: 1, status: 1 }, { unique: true, partialFilterExpression: { status: 'Issued' } });

export const LibraryBookModel = mongoose.models.LibraryBook || mongoose.model<ILibraryBook>('LibraryBook', LibraryBookSchema);
export const LibraryLoanModel = mongoose.models.LibraryLoan || mongoose.model<ILibraryLoan>('LibraryLoan', LibraryLoanSchema);
