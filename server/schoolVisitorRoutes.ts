import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { StudentModel, SchoolVisitorModel, AuditLogModel } from './models/index.ts';

export const schoolVisitorRouter = express.Router();
schoolVisitorRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
const clean = (value: unknown, max: number) => String(value ?? '').trim().replace(/\0/g, '').slice(0, max);
const ready = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Visitor management is temporarily unavailable because the database is offline.' });
  return false;
};
async function audit(session:mongoose.ClientSession,req:AuthenticatedRequest,action:string,id:string,details:string){
  await AuditLogModel.create([{user_id:req.user!.id,user_name:req.user!.name||'School Admin',user_role:req.user!.role,action,target_type:'SchoolVisitor',target_id:id,details,timestamp:new Date().toISOString()}],{session});
}

schoolVisitorRouter.get('/admin/visitors', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    const status = clean(req.query.status, 20);
    if (status && status !== 'CheckedIn' && status !== 'CheckedOut') return res.status(400).json({ error: 'Invalid visitor status filter.' });
    const filter = status ? { status } : {};
    const rows = await SchoolVisitorModel.find(filter).sort({ check_in_at: -1 }).limit(500).lean();
    return res.json({ visitors: rows });
  } catch { return res.status(500).json({ error: 'Unable to load visitor log.' }); }
});

schoolVisitorRouter.post('/admin/visitors', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const visitorName=clean(req.body?.visitor_name,120),phone=clean(req.body?.phone,30),purpose=clean(req.body?.purpose,500),personToVisit=clean(req.body?.person_to_visit,120);
  const phoneDigits=phone.replace(/\D/g,'');
  const studentId=clean(req.body?.student_id,100);
  if(visitorName.length<2||! /^[+0-9()\-\s]+$/.test(phone)||phoneDigits.length<7||phoneDigits.length>15||purpose.length<3||personToVisit.length<2)return res.status(400).json({error:'Visitor name, valid contact number, visit purpose and person to visit are required.'});
  if(req.body?.student_name&&!studentId)return res.status(400).json({error:'Select a verified student record when adding a student name.'});
  const session=await mongoose.startSession();
  try{
    let row:any=null;
    await session.withTransaction(async()=>{
      let studentName='';
      if(studentId){
        const identity:Record<string,unknown>[]=[{record_id:studentId},{admission_no:studentId}];
        if(mongoose.Types.ObjectId.isValid(studentId))identity.push({_id:new mongoose.Types.ObjectId(studentId)});
        const student=await StudentModel.findOne({$or:identity}).session(session).select('record_id full_name academic_status').lean();
        if(!student||student.academic_status!=='Active')throw Object.assign(new Error('Select an active student record.'),{status:404});
        studentName=String(student.full_name||'');
      }
      const created=await SchoolVisitorModel.create([{
        visitor_id:'visitor_'+crypto.randomUUID(),visitor_name:visitorName,phone,purpose,person_to_visit:personToVisit,
        student_id:studentId,student_name:studentName,vehicle_number:clean(req.body?.vehicle_number,30),remarks:clean(req.body?.remarks,500),
        status:'CheckedIn',check_in_at:new Date(),checked_in_by_user_id:req.user!.id,checked_in_by_name:req.user!.name||'School Admin',
      }],{session});
      row=created[0];
      await audit(session,req,'Checked in school visitor',row.visitor_id,visitorName+' · '+purpose);
    });
    return res.status(201).json({success:true,visitor:row});
  }catch(error:any){
    if(error?.status)return res.status(error.status).json({error:error.message});
    return res.status(500).json({error:'Unable to check in visitor. No changes were committed.'});
  }finally{await session.endSession();}
});

schoolVisitorRouter.patch('/admin/visitors/:id/checkout', authenticateToken, requireExactRole(['admin', 'super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const id = clean(req.params.id, 120);
  const session=await mongoose.startSession();
  try{
    let row:any=null;
    await session.withTransaction(async()=>{
      row=await SchoolVisitorModel.findOneAndUpdate(
        {visitor_id:id,status:'CheckedIn'},
        {$set:{status:'CheckedOut',check_out_at:new Date(),checked_out_by_user_id:req.user!.id,checked_out_by_name:req.user!.name||'School Admin'}},
        {new:true,runValidators:true,session},
      );
      if(!row){
        const exists=await SchoolVisitorModel.findOne({visitor_id:id}).session(session).select('status').lean();
        if(!exists)throw Object.assign(new Error('Visitor record not found.'),{status:404});
        throw Object.assign(new Error('This visitor has already checked out.'),{status:409});
      }
      await audit(session,req,'Checked out school visitor',id,row.visitor_name);
    });
    return res.json({success:true,visitor:row});
  }catch(error:any){
    if(error?.status)return res.status(error.status).json({error:error.message});
    return res.status(500).json({error:'Unable to check out visitor. No changes were committed.'});
  }finally{await session.endSession();}
});
