import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { UserModel, StudentModel, StudentTransferClearanceModel, AuditLogModel, TRANSFER_CLEARANCE_DEPARTMENTS } from './models/index.ts';

export const studentTransferClearanceRouter = express.Router();
studentTransferClearanceRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');res.set('Vary','Cookie, Authorization');next();});
const clean=(value:unknown,max:number)=>String(value??'').trim().slice(0,max);
const activeStatuses=['Pending','InProgress'] as const;
const allStatuses=['Pending','InProgress','Cleared','Rejected','Withdrawn'] as const;
const dbReady=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Transfer and withdrawal clearance is temporarily unavailable.'});return false;};
class ClearanceError extends Error{constructor(public status:number,message:string){super(message);}}
function failure(res:Response,error:any,fallback:string){if(error instanceof ClearanceError)return res.status(error.status).json({error:error.message});if(error?.code===11000)return res.status(409).json({error:'An active transfer or withdrawal clearance already exists for this student, or a clearance number was already assigned.'});return res.status(500).json({error:fallback});}
async function findLiveUser(userId:string,roles:string[],session?:ClientSession){
 const identity:Record<string,unknown>[]=[{record_id:userId}];
 if(mongoose.Types.ObjectId.isValid(userId)&&/^[a-fA-F0-9]{24}$/.test(userId))identity.push({_id:new mongoose.Types.ObjectId(userId)});
 const query=UserModel.findOne({$and:[{$or:identity},{role:{$in:roles}},{status:'active'}]});
 return(session?query.session(session):query).lean();
}
async function getLiveParentStudentFilter(userId:string,session?:ClientSession){
 const parent=await findLiveUser(userId,['parent'],session);if(!parent)return null;
 const parentIds=Array.from(new Set([userId,String(parent.record_id||''),String(parent._id||'')].filter(Boolean)));
 const linkedIds=Array.from(new Set([...(Array.isArray(parent.linked_student_ids)?parent.linked_student_ids.map(String):[]),String(parent.linked_id||'')].map(v=>v.trim()).filter(Boolean)));
 if(!linkedIds.length)return[];
 const identity:Record<string,unknown>[]=[{record_id:{$in:linkedIds}},{admission_no:{$in:linkedIds}}];
 const objectIds=linkedIds.filter(id=>mongoose.Types.ObjectId.isValid(id)&&/^[a-fA-F0-9]{24}$/.test(id)).map(id=>new mongoose.Types.ObjectId(id));
 if(objectIds.length)identity.push({_id:{$in:objectIds}});
 return[{$and:[{parent_user_id:{$in:parentIds}},{$or:identity},{academic_status:'Active'}]}];
}
async function findOwnedStudent(req:AuthenticatedRequest,studentId:string,session:ClientSession){
 const idMatch=[{record_id:studentId},{admission_no:studentId},...(mongoose.Types.ObjectId.isValid(studentId)&&/^[a-fA-F0-9]{24}$/.test(studentId)?[{_id:new mongoose.Types.ObjectId(studentId)}]:[])];
 if(req.user!.role==='parent'){
  const filters=await getLiveParentStudentFilter(req.user!.id,session);if(!filters||!filters.length)return null;
  const query=StudentModel.findOne({$and:[...filters,{$or:idMatch}]}).select('record_id admission_no full_name class_name section user_id academic_status');
  return(session?query.session(session):query).lean();
 }
 const liveUser=await findLiveUser(req.user!.id,['student'],session);if(!liveUser)return null;
 const userIds=Array.from(new Set([String(req.user!.id||''),String(liveUser.record_id||''),String(liveUser._id||'')].filter(Boolean)));
 const ownQuery=StudentModel.findOne({$and:[{user_id:{$in:userIds}},{academic_status:'Active'},{$or:idMatch}]}).select('record_id admission_no full_name class_name section user_id academic_status');
 const own=await(session?ownQuery.session(session):ownQuery).lean();if(own)return own;
 const linkedId=String(liveUser.linked_id||'').trim();if(!linkedId)return null;
 const linkedIdentity:Record<string,unknown>[]=[{record_id:linkedId},{admission_no:linkedId}];
 if(mongoose.Types.ObjectId.isValid(linkedId)&&/^[a-fA-F0-9]{24}$/.test(linkedId))linkedIdentity.push({_id:new mongoose.Types.ObjectId(linkedId)});
 const linkedQuery=StudentModel.findOne({$and:[{$or:linkedIdentity},{academic_status:'Active'}]}).select('record_id admission_no full_name class_name section user_id academic_status');
 const linked=await(session?linkedQuery.session(session):linkedQuery).lean();
 if(!linked||(linked.user_id&&!userIds.includes(String(linked.user_id))))return null;
 if(![String(linked.record_id||''),String(linked.admission_no||''),String((linked as any)._id||'')].includes(studentId))return null;
 return linked;
}
async function getOwnedStudentIds(req:AuthenticatedRequest,session?:ClientSession){
 if(req.user!.role==='parent'){
  const filters=await getLiveParentStudentFilter(req.user!.id,session);if(!filters||!filters.length)return null;
  const query=StudentModel.find({$and:filters}).select('record_id').lean();
  const children=await(session?query.session(session):query);
  return children.map(row=>String(row.record_id||(row as any)._id));
 }
 const liveUser=await findLiveUser(req.user!.id,['student'],session);if(!liveUser)return null;
 const userIds=Array.from(new Set([String(req.user!.id||''),String(liveUser.record_id||''),String(liveUser._id||'')].filter(Boolean)));
 const ownQuery=StudentModel.findOne({user_id:{$in:userIds},academic_status:'Active'}).select('record_id').lean();
 const own=await(session?ownQuery.session(session):ownQuery);
 if(own)return[String(own.record_id||(own as any)._id)];
 const linkedId=String(liveUser.linked_id||'').trim();if(!linkedId)return null;
 const linkedQuery=StudentModel.findOne({$and:[{$or:[{record_id:linkedId},{admission_no:linkedId}]},{academic_status:'Active'}]}).select('record_id user_id').lean();
 const linked=await(session?linkedQuery.session(session):linkedQuery);
 if(!linked||(linked.user_id&&!userIds.includes(String(linked.user_id))))return null;
 return[String(linked.record_id||(linked as any)._id)];
}
async function writeAudit(session:ClientSession,req:AuthenticatedRequest,user:any,action:string,requestId:string,details:string){
 await AuditLogModel.create([{user_id:String(user.record_id||user._id),user_name:user.name||'School User',user_role:req.user!.role,action,target_type:'StudentTransferClearance',target_id:requestId,details,timestamp:new Date()}],{session});
}
function pagination(req:AuthenticatedRequest,res:Response){
 const page=req.query.page===undefined?1:Number(req.query.page),limit=req.query.limit===undefined?20:Number(req.query.limit),offset=(page-1)*limit;
 if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset>Number.MAX_SAFE_INTEGER-limit){res.status(400).json({error:'Page must be a positive whole number and limit must be between 1 and 100.'});return null;}
 return{page,limit,offset};
}

studentTransferClearanceRouter.get('/student/transfer-clearance',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!dbReady(res))return;
 try{
  const studentIds=await getOwnedStudentIds(req);
  if(studentIds===null)return res.status(403).json({error:'An active student or parent account with current student links is required.'});
  const paging=pagination(req,res);if(!paging)return;
  const filter={student_id:{$in:studentIds}};
  const[total,requests]=await Promise.all([
   StudentTransferClearanceModel.countDocuments(filter),
   StudentTransferClearanceModel.find(filter).sort({created_at:-1,request_id:1}).skip(paging.offset).limit(paging.limit).lean(),
  ]);
  return res.json({requests,page:paging.page,limit:paging.limit,total,has_more:paging.offset+requests.length<total});
 }catch{return res.status(500).json({error:'Unable to load transfer and withdrawal requests.'});}
});

studentTransferClearanceRouter.post('/student/transfer-clearance',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!dbReady(res))return;
 const studentId=clean(req.body?.student_id,120),requestType=clean(req.body?.request_type,20),reason=clean(req.body?.reason,1000),destination=clean(req.body?.destination_school,200);
 if(!studentId||!['Transfer','Withdrawal'].includes(requestType)||reason.length<10)return res.status(400).json({error:'Choose a student and request type, and provide a reason of at least 10 characters.'});
 const session=await mongoose.startSession();
 try{
  let created:any=null;
  await session.withTransaction(async()=>{
   const requester=await findLiveUser(req.user!.id,[req.user!.role],session);if(!requester)throw new ClearanceError(403,'An active student or parent account is required.');
   const student=await findOwnedStudent(req,studentId,session);if(!student)throw new ClearanceError(403,'You may only request clearance for your own active profile or a currently linked child.');
   const canonicalStudentId=String(student.record_id||(student as any)._id);
   const existing=await StudentTransferClearanceModel.findOne({student_id:canonicalStudentId,status:{$in:activeStatuses}}).session(session).lean();
   if(existing)throw new ClearanceError(409,'An active transfer or withdrawal clearance already exists for this student.');
   const requestId='TCR-'+crypto.randomUUID();
   const checklist=TRANSFER_CLEARANCE_DEPARTMENTS.map(department=>({department,status:'Pending' as const,note:''}));
   const docs=await StudentTransferClearanceModel.create([{
    request_id:requestId,student_id:canonicalStudentId,student_name:student.full_name||'Student',
    admission_no:student.admission_no||'',class_name:student.class_name||'',section:student.section||'',
    request_type:requestType as 'Transfer'|'Withdrawal',reason,destination_school:destination,
    requested_by_user_id:String(requester.record_id||requester._id),requested_by_name:requester.name||'Student/Parent',
    requested_by_role:req.user!.role as 'student'|'parent',status:'Pending',checklist,created_at:new Date(),updated_at:new Date(),
   }],{session});
   created=docs[0];
   await writeAudit(session,req,requester,'Submitted student '+requestType.toLowerCase()+' clearance request',requestId,reason);
  });
  return res.status(201).json({success:true,request:created});
 }catch(error:any){return failure(res,error,'Unable to submit the clearance request. No changes were committed.');}
 finally{await session.endSession();}
});

studentTransferClearanceRouter.post('/student/transfer-clearance/:id/withdraw',authenticateToken,requireExactRole(['student','parent']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!dbReady(res))return;
 const requestId=clean(req.params.id,150);if(!requestId)return res.status(400).json({error:'A valid clearance request ID is required.'});
 const session=await mongoose.startSession();
 try{
  let updated:any=null;
  await session.withTransaction(async()=>{
   const current=await StudentTransferClearanceModel.findOne({request_id:requestId}).session(session);
   if(!current)throw new ClearanceError(404,'Clearance request not found.');
   const requester=await findLiveUser(req.user!.id,[req.user!.role],session);if(!requester)throw new ClearanceError(403,'An active student or parent account is required.');
   const requesterIds=[String(req.user!.id||''),String(requester.record_id||''),String(requester._id||'')];
   if(!requesterIds.includes(current.requested_by_user_id))throw new ClearanceError(403,'Only the original requester may withdraw this pending request.');
   const student=await findOwnedStudent(req,current.student_id,session);
   if(!student||String(student.record_id||(student as any)._id)!==current.student_id)throw new ClearanceError(403,'You may only withdraw a request for your own profile or a currently linked child.');
   if(current.status!=='Pending')throw new ClearanceError(409,'Only pending clearance requests can be withdrawn after submission.');
   updated=await StudentTransferClearanceModel.findOneAndUpdate({request_id:requestId,status:'Pending'},{$set:{status:'Withdrawn',withdrawn_at:new Date(),updated_at:new Date()}},{new:true,runValidators:true,session});
   if(!updated)throw new ClearanceError(409,'The request changed. Refresh and try again.');
   await writeAudit(session,req,requester,'Withdrew student transfer clearance request',requestId,'Requester withdrew the pending clearance request.');
  });
  return res.json({success:true,request:updated});
 }catch(error:any){return failure(res,error,'Unable to withdraw the clearance request. No changes were committed.');}
 finally{await session.endSession();}
});

studentTransferClearanceRouter.get('/admin/transfer-clearance',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!dbReady(res))return;
 try{
  const admin=await findLiveUser(req.user!.id,['admin','super_admin']);if(!admin)return res.status(403).json({error:'An active administrator account is required.'});
  const status=String(req.query.status??'All');const allowedStatuses:string[]=['All',...allStatuses];if(!allowedStatuses.includes(status))return res.status(400).json({error:'Choose a valid clearance status filter.'});
  const paging=pagination(req,res);if(!paging)return;
  const filter:Record<string,unknown>=status==='All'?{}:{status};
  const[total,requests,statusRows]=await Promise.all([
   StudentTransferClearanceModel.countDocuments(filter),
   StudentTransferClearanceModel.find(filter).sort({created_at:-1,request_id:1}).skip(paging.offset).limit(paging.limit).lean(),
   StudentTransferClearanceModel.aggregate([{$group:{_id:'$status',count:{$sum:1}}}]),
  ]);
  const statusCounts:Record<string,number>={Pending:0,InProgress:0,Cleared:0,Rejected:0,Withdrawn:0};
  for(const row of statusRows)if(row._id in statusCounts)statusCounts[row._id]=row.count;
  return res.json({requests,page:paging.page,limit:paging.limit,total,has_more:paging.offset+requests.length<total,status_counts:statusCounts});
 }catch{return res.status(500).json({error:'Unable to load clearance requests.'});}
});

studentTransferClearanceRouter.patch('/admin/transfer-clearance/:id/checklist',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!dbReady(res))return;
 const requestId=clean(req.params.id,150),department=clean(req.body?.department,40),status=clean(req.body?.status,20),note=clean(req.body?.note,500);
 if(!requestId||!(TRANSFER_CLEARANCE_DEPARTMENTS as readonly string[]).includes(department)||!['Pending','Cleared','NotApplicable'].includes(status))return res.status(400).json({error:'Choose a valid clearance request, department and checklist status.'});
 const session=await mongoose.startSession();
 try{
  let updated:any=null;
  await session.withTransaction(async()=>{
   const admin=await findLiveUser(req.user!.id,['admin','super_admin'],session);if(!admin)throw new ClearanceError(403,'An active administrator account is required.');
   const current=await StudentTransferClearanceModel.findOne({request_id:requestId}).session(session);
   if(!current)throw new ClearanceError(404,'Clearance request not found.');
   if(!activeStatuses.includes(current.status as any))throw new ClearanceError(409,'Only pending or in-progress requests can have checklist items updated.');
   updated=await StudentTransferClearanceModel.findOneAndUpdate(
    {request_id:requestId,status:{$in:activeStatuses},'checklist.department':department},
    {$set:{'checklist.$.status':status,'checklist.$.note':note,'checklist.$.updated_by_user_id':String(admin.record_id||admin._id),'checklist.$.updated_by_name':admin.name||'Administrator','checklist.$.updated_at':new Date(),status:'InProgress',updated_at:new Date()}},
    {new:true,runValidators:true,session}
   );
   if(!updated)throw new ClearanceError(409,'This checklist item changed. Refresh and try again.');
   await writeAudit(session,req,admin,'Updated transfer clearance checklist',requestId,department+' marked '+status+(note?' — '+note:''));
  });
  return res.json({success:true,request:updated});
 }catch(error:any){return failure(res,error,'Unable to update the clearance checklist. No changes were committed.');}
 finally{await session.endSession();}
});

studentTransferClearanceRouter.patch('/admin/transfer-clearance/:id/complete',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!dbReady(res))return;
 const requestId=clean(req.params.id,150);if(!requestId)return res.status(400).json({error:'A valid clearance request ID is required.'});
 const session=await mongoose.startSession();
 try{
  let updated:any=null;
  await session.withTransaction(async()=>{
   const admin=await findLiveUser(req.user!.id,['admin','super_admin'],session);if(!admin)throw new ClearanceError(403,'An active administrator account is required.');
   const current=await StudentTransferClearanceModel.findOne({request_id:requestId}).session(session);
   if(!current)throw new ClearanceError(404,'Clearance request not found.');
   if(!activeStatuses.includes(current.status as any))throw new ClearanceError(409,'Only pending or in-progress requests can be completed.');
   const pending=(current.checklist||[]).filter(item=>!['Cleared','NotApplicable'].includes(item.status)).map(item=>item.department);
   if(current.checklist.length!==TRANSFER_CLEARANCE_DEPARTMENTS.length||pending.length)throw new ClearanceError(409,'All six departments must be Cleared or Not Applicable before final clearance. Pending: '+(pending.join(', ')||'checklist configuration'));
   const now=new Date(),dateKey=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(now).replace(/-/g,'');
   const clearanceNumber='CLR-'+dateKey+'-'+crypto.randomUUID().slice(0,8).toUpperCase();
   updated=await StudentTransferClearanceModel.findOneAndUpdate({request_id:requestId,status:{$in:activeStatuses}},{$set:{status:'Cleared',clearance_number:clearanceNumber,cleared_at:now,cleared_by_user_id:String(admin.record_id||admin._id),cleared_by_name:admin.name||'Administrator',updated_at:now}},{new:true,runValidators:true,session});
   if(!updated)throw new ClearanceError(409,'This request changed. Refresh and try again.');
   await writeAudit(session,req,admin,'Completed student transfer clearance',requestId,'Clearance number '+clearanceNumber+' issued; student academic status was not changed.');
  });
  return res.json({success:true,request:updated});
 }catch(error:any){return failure(res,error,'Unable to complete transfer clearance. No changes were committed.');}
 finally{await session.endSession();}
});

studentTransferClearanceRouter.patch('/admin/transfer-clearance/:id/reject',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 if(!dbReady(res))return;
 const requestId=clean(req.params.id,150),reason=clean(req.body?.reason,1000);
 if(!requestId||reason.length<3)return res.status(400).json({error:'A rejection reason of at least 3 characters is required.'});
 const session=await mongoose.startSession();
 try{
  let updated:any=null;
  await session.withTransaction(async()=>{
   const admin=await findLiveUser(req.user!.id,['admin','super_admin'],session);if(!admin)throw new ClearanceError(403,'An active administrator account is required.');
   const current=await StudentTransferClearanceModel.findOne({request_id:requestId}).session(session);
   if(!current)throw new ClearanceError(404,'Clearance request not found.');
   if(!activeStatuses.includes(current.status as any))throw new ClearanceError(409,'Only pending or in-progress requests can be rejected.');
   updated=await StudentTransferClearanceModel.findOneAndUpdate({request_id:requestId,status:{$in:activeStatuses}},{$set:{status:'Rejected',rejection_reason:reason,updated_at:new Date()}},{new:true,runValidators:true,session});
   if(!updated)throw new ClearanceError(409,'This request changed. Refresh and try again.');
   await writeAudit(session,req,admin,'Rejected student transfer clearance request',requestId,reason);
  });
  return res.json({success:true,request:updated});
 }catch(error:any){return failure(res,error,'Unable to reject the clearance request. No changes were committed.');}
 finally{await session.endSession();}
});
