import mongoose, { Schema, type Document } from 'mongoose';

export type StudentGatePassStatus = 'Issued' | 'Returned' | 'Cancelled';
export interface IStudentGatePass extends Document {
  pass_id:string; student_id:string; student_name:string; class_name:string; section:string;
  reason:string; destination:string; guardian_phone:string; departure_at:Date; expected_return_at?:Date;
  status:StudentGatePassStatus; issued_by_user_id:string; issued_by_name:string; returned_at?:Date;
  return_note:string; created_at:Date; updated_at:Date;
}
const StudentGatePassSchema=new Schema<IStudentGatePass>({
  pass_id:{type:String,required:true,unique:true,index:true}, student_id:{type:String,required:true,index:true},
  student_name:{type:String,required:true,trim:true,maxlength:120}, class_name:{type:String,required:true,trim:true,maxlength:80},
  section:{type:String,default:'',trim:true,maxlength:40}, reason:{type:String,required:true,trim:true,maxlength:500},
  destination:{type:String,required:true,trim:true,maxlength:160}, guardian_phone:{type:String,default:'',trim:true,maxlength:30},
  departure_at:{type:Date,required:true}, expected_return_at:{type:Date}, status:{type:String,enum:['Issued','Returned','Cancelled'],default:'Issued',index:true},
  issued_by_user_id:{type:String,required:true}, issued_by_name:{type:String,required:true}, returned_at:{type:Date},
  return_note:{type:String,default:'',maxlength:500},
},{timestamps:{createdAt:'created_at',updatedAt:'updated_at'}});
StudentGatePassSchema.index({status:1,departure_at:-1});
export const StudentGatePassModel=mongoose.models.StudentGatePass||mongoose.model<IStudentGatePass>('StudentGatePass',StudentGatePassSchema);
