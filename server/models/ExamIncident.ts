import mongoose, { Schema, Document } from 'mongoose';

export type ExamIncidentCategory = 'Malpractice'|'DisruptiveBehaviour'|'UnauthorizedMaterial'|'Safety'|'Medical'|'Other';
export type ExamIncidentSeverity = 'Low'|'Medium'|'High'|'Critical';
export type ExamIncidentStatus = 'Open'|'UnderReview'|'Resolved'|'Dismissed';

export interface IExamIncident extends Document {
  incident_id:string; plan_id:string; exam_id:string; exam_title:string; exam_date:string;
  session:'Morning'|'Afternoon'; room:string; class_name:string; section:string;
  category:ExamIncidentCategory; severity:ExamIncidentSeverity; title:string; description:string;
  involved_student_id:string; involved_student_name:string; action_taken:string;
  status:ExamIncidentStatus; resolution_note:string; reported_by_user_id:string;
  reported_by_name:string; reviewed_by_name:string; created_at:Date; updated_at:Date;
}
const schema=new Schema<IExamIncident>({
  incident_id:{type:String,required:true,unique:true,index:true},
  plan_id:{type:String,required:true,index:true}, exam_id:{type:String,required:true,index:true},
  exam_title:{type:String,required:true}, exam_date:{type:String,required:true,index:true},
  session:{type:String,enum:['Morning','Afternoon'],required:true}, room:{type:String,required:true},
  class_name:{type:String,required:true}, section:{type:String,required:true},
  category:{type:String,enum:['Malpractice','DisruptiveBehaviour','UnauthorizedMaterial','Safety','Medical','Other'],required:true},
  severity:{type:String,enum:['Low','Medium','High','Critical'],required:true},
  title:{type:String,required:true,maxlength:120}, description:{type:String,required:true,maxlength:3000},
  involved_student_id:{type:String,default:''}, involved_student_name:{type:String,default:''},
  action_taken:{type:String,default:'',maxlength:1500},
  status:{type:String,enum:['Open','UnderReview','Resolved','Dismissed'],default:'Open',index:true},
  resolution_note:{type:String,default:'',maxlength:1500},
  reported_by_user_id:{type:String,required:true}, reported_by_name:{type:String,required:true},
  reviewed_by_name:{type:String,default:''},
},{timestamps:{createdAt:'created_at',updatedAt:'updated_at'},autoIndex:false});
schema.index({plan_id:1,created_at:-1});
export const ExamIncidentModel=mongoose.models.ExamIncident||mongoose.model<IExamIncident>('ExamIncident',schema);
