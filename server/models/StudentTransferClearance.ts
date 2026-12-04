import mongoose, { Schema, type InferSchemaType } from 'mongoose';

export const TRANSFER_CLEARANCE_DEPARTMENTS = ['Library','Fees','Transport','Inventory','Academic','Documents'] as const;
export type TransferClearanceDepartment = typeof TRANSFER_CLEARANCE_DEPARTMENTS[number];
export type TransferClearanceItemStatus = 'Pending' | 'Cleared' | 'NotApplicable';
export type TransferClearanceStatus = 'Pending' | 'InProgress' | 'Cleared' | 'Rejected' | 'Withdrawn';
export type TransferClearanceRequestType = 'Transfer' | 'Withdrawal';

const ChecklistItemSchema = new Schema({
  department: { type: String, enum: TRANSFER_CLEARANCE_DEPARTMENTS, required: true },
  status: { type: String, enum: ['Pending','Cleared','NotApplicable'], default: 'Pending', required: true },
  note: { type: String, default: '', maxlength: 500 },
  updated_by_user_id: { type: String, default: '' },
  updated_by_name: { type: String, default: '' },
  updated_at: { type: Date },
}, { _id: false });

const StudentTransferClearanceSchema = new Schema({
  request_id: { type: String, required: true, unique: true, index: true },
  clearance_number: { type: String, trim: true, sparse: true, unique: true },
  student_id: { type: String, required: true, index: true },
  student_name: { type: String, required: true },
  admission_no: { type: String, default: '' },
  class_name: { type: String, required: true },
  section: { type: String, default: '' },
  request_type: { type: String, enum: ['Transfer','Withdrawal'], required: true },
  reason: { type: String, required: true, minlength: 10, maxlength: 1000 },
  destination_school: { type: String, default: '', maxlength: 200 },
  requested_by_user_id: { type: String, required: true, index: true },
  requested_by_name: { type: String, required: true },
  requested_by_role: { type: String, enum: ['student','parent'], required: true },
  status: { type: String, enum: ['Pending','InProgress','Cleared','Rejected','Withdrawn'], default: 'Pending', required: true, index: true },
  checklist: { type: [ChecklistItemSchema], default: () => TRANSFER_CLEARANCE_DEPARTMENTS.map(department => ({ department, status: 'Pending' })) },
  admin_note: { type: String, default: '', maxlength: 1000 },
  rejection_reason: { type: String, default: '', maxlength: 1000 },
  withdrawn_at: { type: Date },
  cleared_at: { type: Date },
  cleared_by_user_id: { type: String, default: '' },
  cleared_by_name: { type: String, default: '' },
  created_at: { type: Date, default: Date.now },
  updated_at: { type: Date, default: Date.now },
}, { timestamps: false, autoIndex: false, collection: 'studenttransferclearances' });

StudentTransferClearanceSchema.index({ requested_by_user_id: 1, created_at: -1 });
StudentTransferClearanceSchema.index({ student_id: 1, status: 1 });
StudentTransferClearanceSchema.index(
  { student_id: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['Pending','InProgress'] } }, name: 'student_id_1_active_clearance_unique' }
);

export type StudentTransferClearance = InferSchemaType<typeof StudentTransferClearanceSchema>;
export const StudentTransferClearanceModel = mongoose.models.StudentTransferClearance
  || mongoose.model('StudentTransferClearance', StudentTransferClearanceSchema);
