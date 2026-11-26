import mongoose, { Schema, Document } from 'mongoose';

export type LessonPlanStatus = 'Draft' | 'Planned' | 'Taught';
export interface ILessonPlan extends Document {
  plan_id: string; teacher_id: string; teacher_name: string; class_name: string; section: string; subject: string;
  lesson_date: string; topic: string; learning_objectives: string; teaching_materials: string; activities: string;
  homework: string; duration_minutes: number; status: LessonPlanStatus; created_at: Date; updated_at: Date;
}
const LessonPlanSchema = new Schema<ILessonPlan>({
  plan_id: { type: String, required: true, unique: true, index: true },
  teacher_id: { type: String, required: true, index: true },
  teacher_name: { type: String, required: true, trim: true },
  class_name: { type: String, required: true, trim: true, index: true },
  section: { type: String, required: true, trim: true },
  subject: { type: String, required: true, trim: true, index: true },
  lesson_date: { type: String, required: true, index: true },
  topic: { type: String, required: true, trim: true, maxlength: 180 },
  learning_objectives: { type: String, default: '', maxlength: 2000 },
  teaching_materials: { type: String, default: '', maxlength: 1000 },
  activities: { type: String, default: '', maxlength: 3000 },
  homework: { type: String, default: '', maxlength: 1000 },
  duration_minutes: { type: Number, required: true, min: 5, max: 240, default: 40 },
  status: { type: String, enum: ['Draft', 'Planned', 'Taught'], default: 'Draft', index: true },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, autoIndex: false });
LessonPlanSchema.index({ teacher_id: 1, lesson_date: 1, class_name: 1, section: 1 });
export const LessonPlanModel = mongoose.models.LessonPlan || mongoose.model<ILessonPlan>('LessonPlan', LessonPlanSchema);
