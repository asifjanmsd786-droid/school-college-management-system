import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { FacilityMaintenanceRequestModel, AuditLogModel } from './models/index.ts';

export const facilityMaintenanceRouter = express.Router();
facilityMaintenanceRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
const clean = (value: unknown, max: number) => String(value ?? '').trim().replace(/\0/g, '').slice(0, max);
const statuses = ['Open','InProgress','Completed','Cancelled'] as const;
const priorities = ['Low','Medium','High','Urgent'] as const;
const ready = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Facility maintenance is temporarily unavailable because the database is offline.' });
  return false;
};
async function audit(session:mongoose.ClientSession,req:AuthenticatedRequest,action:string,id:string,details:string){
  await AuditLogModel.create([{user_id:req.user!.id,user_name:req.user!.name||'School Admin',user_role:req.user!.role,action,target_type:'FacilityMaintenanceRequest',target_id:id,details,timestamp:new Date().toISOString()}],{session});
}

facilityMaintenanceRouter.get('/admin/facility-maintenance', authenticateToken, requireExactRole(['admin','super_admin']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  try {
    const status = clean(req.query.status, 20);
    if (status && !statuses.includes(status as typeof statuses[number])) return res.status(400).json({ error: 'Invalid maintenance status filter.' });
    const filter = status ? { status } : {};
    const requests = await FacilityMaintenanceRequestModel.find(filter).sort({ created_at: -1 }).limit(500).lean();
    const priorityRank:Record<string,number>={Urgent:4,High:3,Medium:2,Low:1};
    requests.sort((a,b)=>(priorityRank[String(b.priority)]||0)-(priorityRank[String(a.priority)]||0)||new Date(b.created_at).getTime()-new Date(a.created_at).getTime());
    return res.json({ requests });
  } catch { return res.status(500).json({ error:'Unable to load facility maintenance requests.' }); }
});

facilityMaintenanceRouter.post('/admin/facility-maintenance', authenticateToken, requireExactRole(['admin','super_admin']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  const title=clean(req.body?.title,140), category=clean(req.body?.category,60), location=clean(req.body?.location,120), description=clean(req.body?.description,1500);
  const priority=clean(req.body?.priority,20);
  if (title.length<3 || category.length<2 || location.length<2 || description.length<10 || !priorities.includes(priority as typeof priorities[number])) return res.status(400).json({error:'Provide a valid title, category, location, description (at least 10 characters), and priority.'});
  const session=await mongoose.startSession();
  try{
    let request:any=null;
    await session.withTransaction(async()=>{
      const created=await FacilityMaintenanceRequestModel.create([{
        request_id:'facility_'+crypto.randomUUID(),title,category,location,description,priority,status:'Open',
        reported_by:req.user!.name||req.user!.email||'School Admin',assigned_to:clean(req.body?.assigned_to,120),
      }],{session});
      request=created[0];
      await audit(session,req,'Created facility maintenance request',request.request_id,title+' · '+location+' · '+priority);
    });
    return res.status(201).json({success:true,request});
  }catch{return res.status(500).json({error:'Unable to create facility maintenance request. No changes were committed.'});}
  finally{await session.endSession();}
});

facilityMaintenanceRouter.patch('/admin/facility-maintenance/:id', authenticateToken, requireExactRole(['admin','super_admin']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  const id=clean(req.params.id,120), status=clean(req.body?.status,20);
  const hasAssignedTo=Object.prototype.hasOwnProperty.call(req.body||{},'assigned_to');
  const assignedTo=hasAssignedTo?clean(req.body?.assigned_to,120):undefined;
  const resolutionNote=clean(req.body?.resolution_note,1000);
  if (!statuses.includes(status as typeof statuses[number])) return res.status(400).json({error:'Choose a valid maintenance status.'});
  if (status==='Completed' && resolutionNote.length<3) return res.status(400).json({error:'Add a short resolution note before completing this request.'});
  const session=await mongoose.startSession();
  try{
    let updated:any=null;
    await session.withTransaction(async()=>{
      const current=await FacilityMaintenanceRequestModel.findOne({request_id:id}).session(session);
      if(!current)throw Object.assign(new Error('Maintenance request not found.'),{status:404});
      const transitions:Record<string,string[]>={Open:['InProgress','Cancelled'],InProgress:['Completed','Cancelled'],Completed:[],Cancelled:[]};
      if(!transitions[current.status]?.includes(status))throw Object.assign(new Error('This maintenance status transition is not allowed.'),{status:409});
      updated=await FacilityMaintenanceRequestModel.findOneAndUpdate(
        {request_id:id,status:current.status},
        {$set:{status,...(hasAssignedTo?{assigned_to:assignedTo}:{}),resolution_note:status==='Completed'?resolutionNote:'',completed_at:status==='Completed'?new Date():null}},
        {new:true,runValidators:true,session},
      );
      if(!updated)throw Object.assign(new Error('This maintenance request has already changed.'),{status:409});
      await audit(session,req,'Updated facility maintenance request',updated.request_id,status+' · '+(assignedTo||'Unassigned'));
    });
    return res.json({success:true,request:updated});
  }catch(error:any){
    if(error?.status)return res.status(error.status).json({error:error.message});
    return res.status(500).json({error:'Unable to update facility maintenance request. No changes were committed.'});
  }finally{await session.endSession();}
});
