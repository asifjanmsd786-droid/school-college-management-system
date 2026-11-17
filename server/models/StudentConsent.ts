import mongoose, { Schema, type Document } from 'mongoose';

export type ConsentStatus = 'Pending' | 'Approved' | 'Rejected';
export interface IStudentConsent extends Document {
  consent_id: string; student_id: string; student_name: string; class_name: string; section: string;
  activity_title: string; activity_date?: Date; details: string; consent_given: boolean;
  submitted_by_user_id: string; submitted_by_name: string; submitted_by_role: 'student'|'parent';
  guardian_name: string; guardian_relationship: string; status: ConsentStatus; admin_note: string;
  reviewed_by_user_id: string; reviewed_by_name: string; reviewed_at?: Date; created_at: Date; updated_at: Date;
}
const schema = new Schema<IStudentConsent>({
  consent_id:{type:String,required:true,unique:true,index:true}, student_id:{type:String,required:true,index:true},
  student_name:{type:String,required:true},class_name:{type:String,required:true},section:{type:String,required:true},
  activity_title:{type:String,required:true,maxlength:120},activity_date:{type:Date},
  details:{type:String,required:true,maxlength:1000},consent_given:{type:Boolean,required:true,default:false},
  submitted_by_user_id:{type:String,required:true,index:true},submitted_by_name:{type:String,required:true},
  submitted_by_role:{type:String,enum:['student','parent'],required:true},guardian_name:{type:String,required:true,maxlength:100},
  guardian_relationship:{type:String,required:true,maxlength:50},status:{type:String,enum:['Pending','Approved','Rejected'],default:'Pending',index:true},
  admin_note:{type:String,default:'',maxlength:1000},reviewed_by_user_id:{type:String,default:''},
  reviewed_by_name:{type:String,default:''},reviewed_at:{type:Date},
},{timestamps:{createdAt:'created_at',updatedAt:'updated_at'}});
schema.index({student_id:1,created_at:-1});
schema.index({submitted_by_user_id:1,created_at:-1});
export const StudentConsentModel = mongoose.models.StudentConsent || mongoose.model<IStudentConsent>('StudentConsent',schema);
