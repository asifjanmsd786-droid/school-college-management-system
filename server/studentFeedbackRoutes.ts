import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, StudentModel, StudentFeedbackModel, AuditLogModel } from './models/index.ts';

export const studentFeedbackRouter = express.Router();
studentFeedbackRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
const clean = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
const categories = ['Academic','Facilities','Transport','Safety','Staff','Other'] as const;
const statuses = ['UnderReview','Resolved','Dismissed'] as const;
const ready = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Student feedback service is temporarily unavailable.' });
  return false;
};
let cachedTransactionsSupported:boolean|null=null;
async function transactionsAvailable():Promise<boolean>{
  if(mongoose.connection.readyState!==1||!mongoose.connection.db)return false;
  if(cachedTransactionsSupported!==null)return cachedTransactionsSupported;
  try{
    const hello=await mongoose.connection.db.admin().command({hello:1});
    const topologyType=(mongoose.connection.getClient() as any).topology?.description?.type;
    cachedTransactionsSupported=Boolean(
      hello?.setName ||
      hello?.msg==='isdbgrid' ||
      topologyType==='ReplicaSetWithPrimary' ||
      topologyType==='ReplicaSetNoPrimary' ||
      topologyType==='Sharded'
    );
    return cachedTransactionsSupported;
  }catch{
    const topologyType=(mongoose.connection.getClient() as any).topology?.description?.type;
    cachedTransactionsSupported=topologyType==='ReplicaSetWithPrimary'||topologyType==='Sharded';
    return cachedTransactionsSupported;
  }
}
const requireTransactions=async(res:Response)=>{if(await transactionsAvailable())return true;res.status(503).json({error:'This operation requires MongoDB replica-set or sharded-cluster transaction support.'});return false;};
async function audit(session:mongoose.ClientSession,req:AuthenticatedRequest,action:string,id:string,details:string){
  await AuditLogModel.create([{user_id:req.user?.id||'unknown',user_name:req.user?.name||'User',user_role:req.user?.role||'unknown',action,target_type:'StudentFeedback',target_id:id,details,timestamp:new Date().toISOString()}],{session});
}
async function liveParentFilters(userId:string,session?:mongoose.ClientSession){
  const identity:Record<string,unknown>[]=[{record_id:userId}];
  if(mongoose.Types.ObjectId.isValid(userId))identity.push({_id:new mongoose.Types.ObjectId(userId)});
  let query=UserModel.findOne({$and:[{$or:identity},{role:'parent'},{status:'active'}]}).select('record_id linked_id linked_student_ids');
  if(session)query=query.session(session);
  const parent=await query.lean();if(!parent)return null;
  const parentIds=Array.from(new Set([userId,String(parent.record_id||''),String(parent._id||'')].filter(Boolean)));
  const linked=Array.from(new Set([...(Array.isArray(parent.linked_student_ids)?parent.linked_student_ids.map(String):[]),String(parent.linked_id||'')].map(v=>v.trim()).filter(Boolean)));
  if(!linked.length)return [];
  const studentIdentity:Record<string,unknown>[]=[{record_id:{$in:linked}}];
  const objectIds=linked.filter(v=>mongoose.Types.ObjectId.isValid(v)).map(v=>new mongoose.Types.ObjectId(v));
  if(objectIds.length)studentIdentity.push({_id:{$in:objectIds}});
  return [{$and:[{parent_user_id:{$in:parentIds}},{$or:studentIdentity}]}];
}
async function findOwnedStudent(req:AuthenticatedRequest,studentId?:string,session?:mongoose.ClientSession){
 const identity:Record<string,unknown>[]=[];
 if(studentId){
  identity.push({record_id:studentId},{admission_no:studentId});
  if(mongoose.Types.ObjectId.isValid(studentId)&&/^[a-fA-F0-9]{24}$/.test(studentId))identity.push({_id:new mongoose.Types.ObjectId(studentId)});
 }
 if(req.user!.role==='parent'){
  const filters=await liveParentFilters(req.user!.id,session);
  if(!filters||!filters.length||!studentId)return null;
  let query=StudentModel.findOne({$and:[{$or:filters},{$or:identity}]})
   .select('record_id admission_no full_name class_name section academic_status');
  if(session)query=query.session(session);
  return query.lean();
 }

 const userIdentity:Record<string,unknown>[]=[{record_id:req.user!.id}];
 if(mongoose.Types.ObjectId.isValid(req.user!.id)&&/^[a-fA-F0-9]{24}$/.test(req.user!.id))userIdentity.push({_id:new mongoose.Types.ObjectId(req.user!.id)});
 let userQuery=UserModel.findOne({$and:[{$or:userIdentity},{role:'student'},{status:'active'}]}).select('record_id linked_id');
 if(session)userQuery=userQuery.session(session);
 const liveUser=await userQuery.lean();
 if(!liveUser)return null;
 const userIds=Array.from(new Set([req.user!.id,String(liveUser.record_id||''),String((liveUser as any)._id||'')].filter(Boolean)));

 let ownQuery=StudentModel.findOne({user_id:{$in:userIds}})
  .select('record_id admission_no full_name class_name section academic_status user_id');
 if(session)ownQuery=ownQuery.session(session);
 let student=await ownQuery.lean();

 // Prefer the record owned by the live account. Only legacy profiles without
 // user_id may fall back to the current database linked_id; JWT linked_id is untrusted.
 if(!student){
  const liveLinkedId=String(liveUser.linked_id||'').trim();
  if(!liveLinkedId)return null;
  const linkedIdentity:Record<string,unknown>[]=[{record_id:liveLinkedId},{admission_no:liveLinkedId}];
  if(mongoose.Types.ObjectId.isValid(liveLinkedId)&&/^[a-fA-F0-9]{24}$/.test(liveLinkedId))linkedIdentity.push({_id:new mongoose.Types.ObjectId(liveLinkedId)});
  let linkedQuery=StudentModel.findOne({$and:[
   {$or:linkedIdentity},
   {$or:[{user_id:{$exists:false}},{user_id:null},{user_id:{$in:userIds}}]},
  ]}).select('record_id admission_no full_name class_name section academic_status user_id');
  if(session)linkedQuery=linkedQuery.session(session);
  student=await linkedQuery.lean();
 }
 if(!student)return null;
 if(studentId){
  const ownedIds=[student.record_id,(student as any)._id,student.admission_no].filter(Boolean).map(String);
  if(!ownedIds.includes(studentId))return null;
 }
 return student;
}
studentFeedbackRouter.get('/student/feedback', authenticateToken, requireExactRole(['student','parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    let studentIds:string[]=[];
    if(req.user!.role==='parent'){
      const filters=await liveParentFilters(req.user!.id);
      if(filters===null)return res.status(403).json({error:'An active parent account is required.'});
      if(filters.length){const children=await StudentModel.find({$and:[{$or:filters},{academic_status:'Active'}]}).select('record_id').lean();studentIds=children.map(s=>String(s.record_id||(s as any)._id));}
    }else{
      const student=await findOwnedStudent(req);
      if(!student||student.academic_status!=='Active')return res.status(403).json({error:'An active linked student profile is required.'});
      studentIds=[String(student.record_id||(student as any)._id)];
    }
    const rows=await StudentFeedbackModel.find({student_id:{$in:studentIds}}).sort({created_at:-1}).limit(100).lean();
    return res.json({feedback:rows});
  } catch { return res.status(500).json({ error: 'Unable to load submitted feedback.' }); }
});

studentFeedbackRouter.post('/student/feedback', authenticateToken, requireExactRole(['student','parent']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const studentId = clean(req.body?.student_id, 100);
  const category = clean(req.body?.category, 20);
  const subject = clean(req.body?.subject, 120);
  const message = clean(req.body?.message, 3000);
  if (!studentId || !categories.includes(category as typeof categories[number]) || subject.length < 4 || message.length < 10) {
    return res.status(400).json({ error: 'Select a linked student and category, provide a subject of at least 4 characters and message of at least 10 characters.' });
  }
  if(!await requireTransactions(res))return;
  const session=await mongoose.startSession();
  try{
    let row:any=null;
    await session.withTransaction(async()=>{
      const student=await findOwnedStudent(req,studentId,session);
      if(!student||student.academic_status!=='Active')throw Object.assign(new Error('You may only submit feedback for your own active profile or a verified linked child.'),{status:403});
      const created=await StudentFeedbackModel.create([{
        feedback_id:'feedback_'+crypto.randomUUID(),student_id:String(student.record_id||(student as any)._id),
        student_name:String(student.full_name||''),class_name:String(student.class_name||''),section:String(student.section||''),
        submitted_by_user_id:req.user!.id,submitted_by_name:req.user!.name||'Student/Parent',
        submitted_by_role:req.user!.role as 'student'|'parent',category,subject,message,status:'Submitted',
      }],{session});
      row=created[0];
      await audit(session,req,'Submitted student feedback',row.feedback_id,category+' · '+subject);
    });
    return res.status(201).json({success:true,feedback:row});
  }catch(error:any){
    if(error?.status)return res.status(error.status).json({error:error.message});
    return res.status(500).json({error:'Unable to submit feedback. No changes were committed.'});
  }finally{await session.endSession();}
});

studentFeedbackRouter.get('/admin/feedback', authenticateToken, requireExactRole(['admin','super_admin']), async (_req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    const rows = await StudentFeedbackModel.find({}).sort({ created_at: -1 }).limit(1000).lean();
    return res.json({ feedback: rows });
  } catch { return res.status(500).json({ error: 'Unable to load feedback queue.' }); }
});

studentFeedbackRouter.patch('/admin/feedback/:id/review', authenticateToken, requireExactRole(['admin','super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const id = clean(req.params.id, 120);
  const status = clean(req.body?.status, 20);
  const response = clean(req.body?.admin_response, 1500);
  if (!id || !statuses.includes(status as typeof statuses[number])) return res.status(400).json({ error: 'Choose Under Review, Resolved or Dismissed.' });
  if (status === 'Resolved' && response.length < 3) return res.status(400).json({ error: 'A response is required when resolving feedback.' });
  if(!await requireTransactions(res))return;
  const session=await mongoose.startSession();
  try{
    let updated:any=null;
    await session.withTransaction(async()=>{
      const row=await StudentFeedbackModel.findOne({feedback_id:id}).session(session);
      if(!row)throw Object.assign(new Error('Feedback not found.'),{status:404});
      if(row.status==='Resolved'||row.status==='Dismissed')throw Object.assign(new Error('Closed feedback cannot be changed.'),{status:409});
      updated=await StudentFeedbackModel.findOneAndUpdate(
        {feedback_id:id,status:{$in:['Submitted','UnderReview']}},
        {$set:{status,admin_response:response,reviewed_by_user_id:req.user!.id,reviewed_by_name:req.user!.name||'School Admin',reviewed_at:new Date()}},
        {new:true,runValidators:true,session},
      );
      if(!updated)throw Object.assign(new Error('Feedback was already closed or changed.'),{status:409});
      await audit(session,req,'Reviewed student feedback',id,status+' · '+updated.subject);
    });
    return res.json({success:true,feedback:updated});
  }catch(error:any){
    if(error?.status)return res.status(error.status).json({error:error.message});
    return res.status(500).json({error:'Unable to review feedback. No changes were committed.'});
  }finally{await session.endSession();}

});
