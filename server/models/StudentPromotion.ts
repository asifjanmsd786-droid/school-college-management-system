import mongoose, { Schema, Document } from 'mongoose';

export type PromotionDecision = 'Pending' | 'Promoted' | 'Retained' | 'Deferred';
export interface IStudentPromotion extends Document {
  promotion_id: string; student_id: string; student_name: string;
  from_class: string; from_section: string; to_class: string; to_section: string;
  from_academic_year: string; to_academic_year: string; decision: PromotionDecision;
  notes: string; decided_by_name: string; decided_at?: Date; created_at: Date; updated_at: Date;
}
const StudentPromotionSchema = new Schema<IStudentPromotion>({
  promotion_id:{type:String,required:true,unique:true,index:true,trim:true},
  student_id:{type:String,required:true,index:true,trim:true},
  student_name:{type:String,required:true,trim:true},
  from_class:{type:String,required:true,trim:true},from_section:{type:String,default:'A',trim:true},
  to_class:{type:String,required:true,trim:true},to_section:{type:String,default:'A',trim:true},
  from_academic_year:{type:String,required:true,trim:true},to_academic_year:{type:String,required:true,trim:true},
  decision:{type:String,enum:['Pending','Promoted','Retained','Deferred'],default:'Pending',index:true},
  notes:{type:String,default:'',trim:true},decided_by_name:{type:String,default:'',trim:true},decided_at:{type:Date},
},{timestamps:{createdAt:'created_at',updatedAt:'updated_at'},autoIndex:false});
StudentPromotionSchema.index({student_id:1,to_academic_year:1},{unique:true});
export const StudentPromotionModel=mongoose.models.StudentPromotion||mongoose.model<IStudentPromotion>('StudentPromotion',StudentPromotionSchema);
