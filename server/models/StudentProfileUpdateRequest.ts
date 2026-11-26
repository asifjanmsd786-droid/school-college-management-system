import mongoose, { Schema, type Document } from 'mongoose';

export type ProfileUpdateStatus = 'Pending' | 'Approved' | 'Rejected';
export interface IStudentProfileUpdateRequest extends Document {
  request_id:string; student_id:string; student_name:string; class_name:string; section:string;
  requested_by_user_id:string; requested_by_name:string; requested_by_role:'student'|'parent';
  changes:{contact_no?:string;address?:string;emergency_contact?:string};
  original_values:{contact_no?:string;address?:string;emergency_contact?:string};
  reason:string; status:ProfileUpdateStatus; review_note:string;
  reviewed_by_user_id:string; reviewed_by_name:string; reviewed_at?:Date; created_at:Date; updated_at:Date;
}
const schema=new Schema<IStudentProfileUpdateRequest>({
 request_id:{type:String,required:true,unique:true,index:true},student_id:{type:String,required:true,index:true},
 student_name:{type:String,required:true},class_name:{type:String,required:true},section:{type:String,default:''},
 requested_by_user_id:{type:String,required:true,index:true},requested_by_name:{type:String,required:true},
 requested_by_role:{type:String,enum:['student','parent'],required:true},
 changes:{contact_no:{type:String,default:''},address:{type:String,default:''},emergency_contact:{type:String,default:''}},
 original_values:{contact_no:{type:String,default:''},address:{type:String,default:''},emergency_contact:{type:String,default:''}},
 reason:{type:String,required:true,maxlength:1000},status:{type:String,enum:['Pending','Approved','Rejected'],default:'Pending',index:true},
 review_note:{type:String,default:'',maxlength:1000},reviewed_by_user_id:{type:String,default:''},reviewed_by_name:{type:String,default:''},reviewed_at:{type:Date}
},{timestamps:{createdAt:'created_at',updatedAt:'updated_at'},autoIndex:false});
schema.index({student_id:1,created_at:-1});
schema.index({student_id:1},{unique:true,partialFilterExpression:{status:'Pending'},name:'student_id_1_pending_profile_update_unique'});
export const StudentProfileUpdateRequestModel=mongoose.models.StudentProfileUpdateRequest||mongoose.model<IStudentProfileUpdateRequest>('StudentProfileUpdateRequest',schema);
