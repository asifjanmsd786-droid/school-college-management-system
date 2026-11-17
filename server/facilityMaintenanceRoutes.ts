import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { FacilityMaintenanceRequestModel, AuditLogModel } from './models/index.ts';

export const facilityMaintenanceRouter = express.Router();
const clean = (value: unknown, max: number) => String(value ?? '').trim().replace(/\0/g, '').slice(0, max);
const statuses = ['Open','InProgress','Completed','Cancelled'] as const;
const priorities = ['Low','Medium','High','Urgent'] as const;
const ready = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Facility maintenance is temporarily unavailable because the database is offline.' });
  return false;
};
async function audit(req: AuthenticatedRequest, action: string, id: string, details: string) {
  await AuditLogModel.create({ user_id:req.user!.id, user_name:req.user!.name || 'School Admin', user_role:req.user!.role, action, target_type:'FacilityMaintenanceRequest', target_id:id, details, timestamp:new Date().toISOString() });
}

facilityMaintenanceRouter.get('/admin/facility-maintenance', authenticateToken, requireExactRole(['admin','super_admin']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  try {
    const status = clean(req.query.status, 20);
    const filter = statuses.includes(status as typeof statuses[number]) ? { status } : {};
    const requests = await FacilityMaintenanceRequestModel.find(filter).sort({ priority: -1, created_at: -1 }).limit(500).lean();
    return res.json({ requests });
  } catch { return res.status(500).json({ error:'Unable to load facility maintenance requests.' }); }
});

facilityMaintenanceRouter.post('/admin/facility-maintenance', authenticateToken, requireExactRole(['admin','super_admin']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  const title=clean(req.body?.title,140), category=clean(req.body?.category,60), location=clean(req.body?.location,120), description=clean(req.body?.description,1500);
  const priority=clean(req.body?.priority,20);
  if (title.length<3 || category.length<2 || location.length<2 || description.length<10 || !priorities.includes(priority as typeof priorities[number])) return res.status(400).json({error:'Provide a valid title, category, location, description (at least 10 characters), and priority.'});
  try {
    const request = await FacilityMaintenanceRequestModel.create({
      request_id:'facility_'+crypto.randomUUID(), title, category, location, description, priority,
      status:'Open', reported_by:req.user!.name || req.user!.email || 'School Admin',
      assigned_to:clean(req.body?.assigned_to,120),
    });
    await audit(req,'Created facility maintenance request',request.request_id,title+' · '+location+' · '+priority);
    return res.status(201).json({success:true,request});
  } catch { return res.status(500).json({error:'Unable to create facility maintenance request.'}); }
});

facilityMaintenanceRouter.patch('/admin/facility-maintenance/:id', authenticateToken, requireExactRole(['admin','super_admin']), async (req: AuthenticatedRequest,res: Response) => {
  if (!ready(res)) return;
  const id=clean(req.params.id,120), status=clean(req.body?.status,20);
  const assignedTo=clean(req.body?.assigned_to,120), resolutionNote=clean(req.body?.resolution_note,1000);
  if (!statuses.includes(status as typeof statuses[number])) return res.status(400).json({error:'Choose a valid maintenance status.'});
  if (status==='Completed' && resolutionNote.length<3) return res.status(400).json({error:'Add a short resolution note before completing this request.'});
  try {
    const request=await FacilityMaintenanceRequestModel.findOne({request_id:id});
    if (!request) return res.status(404).json({error:'Maintenance request not found.'});
    if (request.status==='Completed' || request.status==='Cancelled') return res.status(409).json({error:'Closed maintenance requests cannot be changed.'});
    request.status=status as typeof statuses[number];
    request.assigned_to=assignedTo;
    if (status==='Completed') { request.resolution_note=resolutionNote; request.completed_at=new Date(); }
    if (status!=='Completed') { request.resolution_note=resolutionNote; request.completed_at=undefined; }
    await request.save();
    await audit(req,'Updated facility maintenance request',request.request_id,status+' · '+(assignedTo || 'Unassigned'));
    return res.json({success:true,request});
  } catch { return res.status(500).json({error:'Unable to update facility maintenance request.'}); }
});
