import mongoose, { Schema, Document } from 'mongoose';

export type TeacherDailyAttendanceStatus = 'Present' | 'Late' | 'Absent';
export interface ITeacherDailyAttendance extends Document {
  attendance_id: string; teacher_id: string; teacher_user_id: string; teacher_name: string;
  date_key: string; status: TeacherDailyAttendanceStatus; check_in_at?: Date | null; check_out_at?: Date | null;
  check_in_note?: string; check_out_note?: string; created_at: Date; updated_at: Date;
}
const TeacherDailyAttendanceSchema = new Schema<ITeacherDailyAttendance>({
  attendance_id:{type:String,required:true,unique:true,index:true},
  teacher_id:{type:String,required:true,index:true},
  teacher_user_id:{type:String,required:true,index:true},
  teacher_name:{type:String,required:true,trim:true},
  date_key:{type:String,required:true},
  status:{type:String,enum:['Present','Late','Absent'],required:true},
  check_in_at:{type:Date,default:null},
  check_out_at:{type:Date,default:null},
  check_in_note:{type:String,default:'',maxlength:300},
  check_out_note:{type:String,default:'',maxlength:300},
},{timestamps:{createdAt:'created_at',updatedAt:'updated_at'},autoIndex:false});
TeacherDailyAttendanceSchema.index({teacher_id:1,date_key:1},{unique:true});
TeacherDailyAttendanceSchema.index({date_key:1,status:1});
TeacherDailyAttendanceSchema.index({teacher_user_id:1,date_key:-1});
export const TeacherDailyAttendanceModel = mongoose.models.TeacherDailyAttendance || mongoose.model<ITeacherDailyAttendance>('TeacherDailyAttendance',TeacherDailyAttendanceSchema);
