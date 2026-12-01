import mongoose, { Schema, type Document } from 'mongoose';

export interface IQrAttendanceToken extends Document {
  token_hash: string;
  student_id: string;
  issued_by_user_id: string;
  expires_at: Date;
  used_at?: Date;
  is_used: boolean;
  used_by_teacher_user_id?: string;
  created_at: Date;
}

const QrAttendanceTokenSchema = new Schema<IQrAttendanceToken>({
  token_hash: { type: String, required: true, unique: true },
  student_id: { type: String, required: true, index: true },
  issued_by_user_id: { type: String, required: true },
  expires_at: { type: Date, required: true },
  used_at: { type: Date },
  is_used: { type: Boolean, required: true, default: false },
  used_by_teacher_user_id: { type: String, default: '' },
  created_at: { type: Date, default: Date.now },
}, { autoIndex: false });

QrAttendanceTokenSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });
QrAttendanceTokenSchema.index({ student_id: 1, used_at: 1, expires_at: 1 });
// Only one unused QR token may exist per student; concurrent issuance is serialized by MongoDB.
QrAttendanceTokenSchema.index(
  { student_id: 1 },
  { unique: true, partialFilterExpression: { is_used: false }, name: 'student_id_1_unused_qr_unique' },
);

export const QrAttendanceTokenModel =
  mongoose.models.QrAttendanceToken ||
  mongoose.model<IQrAttendanceToken>('QrAttendanceToken', QrAttendanceTokenSchema);
