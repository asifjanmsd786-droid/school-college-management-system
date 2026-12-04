import mongoose,{Schema,type Document}from'mongoose';
export type TeacherSubstitutionStatus='Scheduled'|'Acknowledged'|'Completed'|'Cancelled';
export interface ITeacherSubstitution extends Document{
 substitution_id:string; timetable_id:string; date_key:string; day:string; original_teacher_id:string; original_teacher_name:string;
 substitute_teacher_id:string; substitute_teacher_name:string; class_name:string; section:string; subject:string; minute_slots:string[];
 start_time:string; end_time:string; room:string; reason:string; notes:string; status:TeacherSubstitutionStatus;
 created_by_user_id:string; created_by_name:string; cancelled_by_user_id?:string; cancelled_at?:Date; cancel_reason?:string;
 created_at:Date;updated_at:Date;
}
const schema=new Schema<ITeacherSubstitution>({
 substitution_id:{type:String,required:true,unique:true,index:true},
 timetable_id:{type:String,required:true,index:true},date_key:{type:String,required:true,index:true},day:{type:String,required:true},
 original_teacher_id:{type:String,required:true,index:true},original_teacher_name:{type:String,required:true},
 substitute_teacher_id:{type:String,required:true,index:true},substitute_teacher_name:{type:String,required:true},minute_slots:{type:[String],required:true,validate:(values:string[])=>values.length>0&&values.length<=1440},
 class_name:{type:String,required:true},section:{type:String,required:true},subject:{type:String,required:true},
 start_time:{type:String,required:true},end_time:{type:String,required:true},room:{type:String,default:''},
 reason:{type:String,required:true,maxlength:500},notes:{type:String,default:'',maxlength:1000},
 status:{type:String,enum:['Scheduled','Acknowledged','Completed','Cancelled'],default:'Scheduled',index:true},
 created_by_user_id:{type:String,required:true},created_by_name:{type:String,required:true},
 cancelled_by_user_id:{type:String,default:''},cancelled_at:{type:Date},cancel_reason:{type:String,default:''}
},{timestamps:{createdAt:'created_at',updatedAt:'updated_at'},autoIndex:false});
schema.index({timetable_id:1,date_key:1},{unique:true,partialFilterExpression:{status:{$in:['Scheduled','Acknowledged','Completed']}},name:'teacher_substitution_slot_date_unique'});
schema.index({substitute_teacher_id:1,date_key:1,status:1},{name:'teacher_substitution_teacher_date_status'});
schema.index({substitute_teacher_id:1,date_key:1,minute_slots:1},{unique:true,partialFilterExpression:{status:{$in:['Scheduled','Acknowledged']}},name:'uniq_active_substitute_teacher_minute'});
schema.index({date_key:1,class_name:1,section:1,minute_slots:1},{unique:true,partialFilterExpression:{status:{$in:['Scheduled','Acknowledged']}},name:'uniq_active_class_section_minute'});
schema.index({date_key:1,status:1},{name:'teacher_substitution_date_status'});
export const TeacherSubstitutionModel=mongoose.models.TeacherSubstitution||mongoose.model<ITeacherSubstitution>('TeacherSubstitution',schema);
