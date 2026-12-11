import mongoose, { Schema, Document } from 'mongoose';

export type AdmissionStatus = 'Submitted' | 'Under Review' | 'Documents Incomplete' | 'Approved' | 'Rejected' | 'Enrolled';

export interface IAdmission extends Document {
  application_no: string;
  student_name: string;
  father_name: string;
  dob: string;
  gender: 'Male' | 'Female' | 'Other';
  class_applying: string;
  previous_school: string;
  previous_class: string;
  previous_academic_session: string;
  previous_examination_result: string;
  student_contact: string;
  emergency_contact: string;
  parent_phone: string;
  parent_email: string;
  guardian_name: string;
  guardian_relation: string;
  guardian_phone: string;
  guardian_email: string;
  guardian_address: string;
  address: string;
  city_district: string;
  documents: { title: string; filename: string; verified?: boolean }[];
  status: AdmissionStatus;
  remarks?: string;
  enrolled_student_id?: string;
  parent_id?: string;
  created_at: Date;
  updated_at: Date;
}

const AdmissionSchema = new Schema<IAdmission>(
  {
    application_no: { type: String, required: true, unique: true, index: true, trim: true },
    student_name: { type: String, required: true, trim: true, index: true },
    father_name: { type: String, required: true, trim: true },
    dob: { type: String, required: true },
    gender: { type: String, enum: ['Male', 'Female', 'Other'], required: true },
    class_applying: { type: String, required: true, trim: true, index: true },
    previous_school: { type: String, default: '', trim: true },
    previous_class: { type: String, default: '', trim: true },
    previous_academic_session: { type: String, default: '', trim: true },
    previous_examination_result: { type: String, default: '', trim: true },
    student_contact: { type: String, default: '', trim: true },
    emergency_contact: { type: String, required: true, trim: true },
    parent_phone: { type: String, required: true, trim: true },
    parent_email: { type: String, default: '', trim: true, lowercase: true },
    guardian_name: { type: String, required: true, trim: true },
    guardian_relation: { type: String, required: true, trim: true },
    guardian_phone: { type: String, required: true, trim: true },
    guardian_email: { type: String, default: '', trim: true, lowercase: true },
    guardian_address: { type: String, default: '', trim: true },
    address: { type: String, default: '', trim: true },
    city_district: { type: String, default: '', trim: true },
    documents: [{
      title: { type: String, default: '' },
      filename: { type: String, default: '' },
      verified: { type: Boolean, default: false },
    }],
    status: {
      type: String,
      enum: ['Submitted', 'Under Review', 'Documents Incomplete', 'Approved', 'Rejected', 'Enrolled'],
      default: 'Submitted',
      index: true,
    },
    remarks: { type: String, default: '' },
    enrolled_student_id: { type: String, default: '', index: true },
    parent_id: { type: String, default: '', index: true },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
);

export const AdmissionModel =
  (mongoose.models.Admission as mongoose.Model<IAdmission>) ||
  mongoose.model<IAdmission>('Admission', AdmissionSchema);
