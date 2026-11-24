import express, { type Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { authenticateToken, requireExactRole, type AuthenticatedRequest } from './auth.ts';
import { AlumniRecordModel, AuditLogModel } from './models/index.ts';

export const alumniRouter = express.Router();
alumniRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
const clean = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const ready = (res: Response) => {
  if (mongoose.connection.readyState === 1) return true;
  res.status(503).json({ error: 'Alumni service is temporarily unavailable.' });
  return false;
};
async function audit(session:mongoose.ClientSession,req:AuthenticatedRequest,action:string,id:string,details:string){
  await AuditLogModel.create([{user_id:req.user?.id||'unknown',user_name:req.user?.name||'User',user_role:req.user?.role||'unknown',action,target_type:'AlumniRecord',target_id:id,details,timestamp:new Date().toISOString()}],{session});
}

alumniRouter.get('/admin/alumni', authenticateToken, requireExactRole(['admin','super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  try {
    const search = clean(req.query.search, 100);
    const status = clean(req.query.status, 20);
    if (status && !['Active','Inactive'].includes(status)) return res.status(400).json({error:'Invalid alumni status filter.'});
    const filter: Record<string, unknown> = {};
    if (status) filter.status = status;
    if (search) filter.$or = [
      { full_name: { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } },
      { last_class: { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } },
    ];
    const rows = await AlumniRecordModel.find(filter).sort({ graduation_year: -1, full_name: 1, _id: 1 }).limit(1000).lean();
    return res.json({ alumni: rows });
  } catch { return res.status(500).json({ error: 'Unable to load alumni records.' }); }
});

alumniRouter.post('/admin/alumni', authenticateToken, requireExactRole(['admin','super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const fullName = clean(req.body?.full_name, 120);
  const lastClass = clean(req.body?.last_class, 60);
  const year = Number(req.body?.graduation_year);
  const email = clean(req.body?.contact_email, 254).toLowerCase();
  const phone = clean(req.body?.contact_phone, 30);
  if (fullName.length < 2 || lastClass.length < 1 || !Number.isInteger(year) || year < 1950 || year > new Date().getFullYear() + 1) {
    return res.status(400).json({ error: 'Provide a valid alumni name, last class and graduation year.' });
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Provide a valid contact email.' });
  const phoneDigits=phone.replace(/\D/g,'');
  if(phone&&(!/^[+0-9()\-\s]+$/.test(phone)||phoneDigits.length<7||phoneDigits.length>15))return res.status(400).json({error:'Provide a valid contact phone number.'});
  const session=await mongoose.startSession();
  try{
    let row:any=null;
    await session.withTransaction(async()=>{
      const created=await AlumniRecordModel.create([{
        alumni_id:'alumni_'+crypto.randomUUID(),full_name:fullName,graduation_year:year,last_class:lastClass,
        contact_email:email,contact_phone:phone,current_occupation:clean(req.body?.current_occupation,120),
        achievements:clean(req.body?.achievements,2000),notes:clean(req.body?.notes,2000),
        contact_consent:req.body?.contact_consent===true,status:'Active',
        created_by_user_id:req.user!.id,created_by_name:req.user!.name||'School Admin',
      }],{session});
      row=created[0];
      await audit(session,req,'Created alumni record',row.alumni_id,fullName+' · '+year);
    });
    return res.status(201).json({success:true,alumni:row});
  }catch(error:any){if(error?.code===11000)return res.status(409).json({error:'An alumni record with this identifier already exists.'});return res.status(500).json({error:'Unable to create alumni record. No changes were committed.'});}
  finally{await session.endSession();}
});

alumniRouter.patch('/admin/alumni/:id', authenticateToken, requireExactRole(['admin','super_admin']), async (req: AuthenticatedRequest, res: Response) => {
  if (!ready(res)) return;
  const id = clean(req.params.id, 120);
  const allowed = ['full_name','graduation_year','last_class','contact_email','contact_phone','current_occupation','achievements','notes','contact_consent','status'] as const;
  const update: Record<string, unknown> = {};
  for (const key of allowed) if (req.body?.[key] !== undefined) update[key] = req.body[key];
  if (typeof update.full_name === 'string') update.full_name = clean(update.full_name, 120);
  if (typeof update.last_class === 'string') update.last_class = clean(update.last_class, 60);
  if (typeof update.contact_email === 'string') update.contact_email = clean(update.contact_email, 254).toLowerCase();
  if (typeof update.contact_phone === 'string') update.contact_phone = clean(update.contact_phone, 30);
  if (typeof update.current_occupation === 'string') update.current_occupation = clean(update.current_occupation, 120);
  if (typeof update.achievements === 'string') update.achievements = clean(update.achievements, 2000);
  if (typeof update.notes === 'string') update.notes = clean(update.notes, 2000);
  if (update.graduation_year !== undefined && (!Number.isInteger(Number(update.graduation_year)) || Number(update.graduation_year) < 1950 || Number(update.graduation_year) > new Date().getFullYear() + 1)) return res.status(400).json({ error: 'Invalid graduation year.' });
  if (update.contact_consent !== undefined && typeof update.contact_consent !== 'boolean') return res.status(400).json({ error: 'Contact consent must be a boolean.' });
  if (update.status !== undefined && !['Active','Inactive'].includes(String(update.status))) return res.status(400).json({ error: 'Invalid alumni status.' });
  if(Object.keys(update).length===0)return res.status(400).json({error:'Provide at least one field to update.'});
  if(typeof update.full_name==='string'&&update.full_name.length<2)return res.status(400).json({error:'Full name must contain at least 2 characters.'});
  if(typeof update.last_class==='string'&&update.last_class.length<1)return res.status(400).json({error:'Last class is required.'});
  if(typeof update.contact_email==='string'&&update.contact_email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(update.contact_email))return res.status(400).json({error:'Provide a valid contact email.'});
  if(typeof update.contact_phone==='string'&&update.contact_phone){const digits=update.contact_phone.replace(/\D/g,'');if(!/^[+0-9()\-\s]+$/.test(update.contact_phone)||digits.length<7||digits.length>15)return res.status(400).json({error:'Provide a valid contact phone number.'});}
  if(update.graduation_year!==undefined)update.graduation_year=Number(update.graduation_year);
  const session=await mongoose.startSession();
  try{
    let row:any=null;
    await session.withTransaction(async()=>{
      const current=await AlumniRecordModel.findOne({alumni_id:id}).session(session);
      if(!current)throw Object.assign(new Error('Alumni record not found.'),{status:404});
      Object.assign(current,update,{updated_by_user_id:req.user!.id});
      await current.save({session});
      row=current;
      await audit(session,req,'Updated alumni record',id,row.full_name);
    });
    return res.json({success:true,alumni:row});
  }catch(error:any){
    if(error?.status)return res.status(error.status).json({error:error.message});
    return res.status(500).json({error:'Unable to update alumni record. No changes were committed.'});
  }finally{await session.endSession();}
});
