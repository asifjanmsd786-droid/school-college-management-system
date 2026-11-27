import mongoose, { Schema, type Document } from 'mongoose';

export type PerformanceRating = 1 | 2 | 3 | 4 | 5;
export interface IStaffPerformanceReview extends Document {
  review_id: string;
  teacher_id: string;
  teacher_name: string;
  subject: string;
  review_period: string;
  ratings: { teaching_quality: number; punctuality: number; classroom_management: number; student_engagement: number; professional_development: number };
  overall_score: number;
  strengths: string;
  improvement_areas: string;
  goals: string;
  confidential_note: string;
  reviewed_by_user_id: string;
  reviewed_by_name: string;
  created_at: Date;
  updated_at: Date;
}
const RatingSchema = new Schema({
  teaching_quality: { type: Number, min: 1, max: 5, required: true },
  punctuality: { type: Number, min: 1, max: 5, required: true },
  classroom_management: { type: Number, min: 1, max: 5, required: true },
  student_engagement: { type: Number, min: 1, max: 5, required: true },
  professional_development: { type: Number, min: 1, max: 5, required: true },
}, { _id: false });
const StaffPerformanceReviewSchema = new Schema<IStaffPerformanceReview>({
  review_id: { type: String, required: true, unique: true, index: true },
  teacher_id: { type: String, required: true, index: true },
  teacher_name: { type: String, required: true },
  subject: { type: String, default: '' },
  review_period: { type: String, required: true, trim: true, maxlength: 80, index: true },
  ratings: { type: RatingSchema, required: true },
  overall_score: { type: Number, required: true, min: 1, max: 5 },
  strengths: { type: String, default: '', maxlength: 2000 },
  improvement_areas: { type: String, default: '', maxlength: 2000 },
  goals: { type: String, default: '', maxlength: 2000 },
  confidential_note: { type: String, default: '', maxlength: 2000 },
  reviewed_by_user_id: { type: String, required: true },
  reviewed_by_name: { type: String, required: true },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });
StaffPerformanceReviewSchema.index({ teacher_id: 1, created_at: -1 });
// A teacher receives at most one appraisal for a given review period.
StaffPerformanceReviewSchema.index({ teacher_id: 1, review_period: 1 }, { unique: true, name: 'uniq_staff_review_teacher_period' });
export const StaffPerformanceReviewModel = mongoose.models.StaffPerformanceReview || mongoose.model<IStaffPerformanceReview>('StaffPerformanceReview', StaffPerformanceReviewSchema);
