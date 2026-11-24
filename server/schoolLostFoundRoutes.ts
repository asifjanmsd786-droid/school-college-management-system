import express,{type Response}from'express';
import mongoose from'mongoose';
import crypto from'crypto';
import{authenticateToken,requireExactRole,type AuthenticatedRequest}from'./auth.ts';
import{AuditLogModel,SchoolLostFoundModel}from'./models/index.ts';
export const schoolLostFoundRouter=express.Router();
const categories=['Other','Books & Stationery','Clothing','Electronics','Keys & Accessories','Sports Equipment'] as const;
const statuses=['Found','Claimed','Disposed'] as const;
const transitions:Record<string,string[]>={Found:['Claimed','Disposed'],Claimed:['Found','Disposed'],Disposed:[]};
const clean=(value:unknown,max:number)=>String(value??'').trim().slice(0,max);
const validDate=(value:unknown)=>{if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const parsed=new Date(value+'T00:00:00Z');return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;};
const schoolToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Lost and found service is temporarily unavailable.'});return false;};
const dto=(row:any)=>({
 item_id:String(row.item_id),item_name:String(row.item_name),description:String(row.description||''),category:String(row.category||'Other'),
 location_found:String(row.location_found),date_found:String(row.date_found),status:row.status,claimed_by:String(row.claimed_by||''),
 claim_contact:String(row.claim_contact||''),notes:String(row.notes||''),recorded_by_name:String(row.recorded_by_name||''),
 created_at:row.created_at?new Date(row.created_at).toISOString():undefined,
});
async function audit(session:mongoose.ClientSession,req:AuthenticatedRequest,action:string,id:string,details:string){
 await AuditLogModel.create([{user_id:req.user!.id,user_name:req.user!.name||'School Admin',user_role:req.user!.role,action,target_type:'SchoolLostFound',target_id:id,details,timestamp:new Date().toISOString()}],{session});
}
schoolLostFoundRouter.get('/admin/lost-and-found',authenticateToken,requireExactRole(['admin','super_admin']),async(_req:AuthenticatedRequest,res:Response)=>{
 res.set('Cache-Control','private, no-store');if(!ready(res))return;
 try{const rows=await SchoolLostFoundModel.find({}).sort({date_found:-1,created_at:-1}).limit(500).lean();return res.json({items:rows.map(dto)});}
 catch{return res.status(500).json({error:'Unable to load lost and found records.'});}
});
schoolLostFoundRouter.post('/admin/lost-and-found',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 res.set('Cache-Control','private, no-store');if(!ready(res))return;
 const itemName=clean(req.body?.item_name,120),location=clean(req.body?.location_found,120),date=clean(req.body?.date_found,10);
 const category=clean(req.body?.category,50)||'Other';
 if(itemName.length<2||!location||!validDate(date)||date>schoolToday())return res.status(400).json({error:'A valid item name, location and non-future found date are required.'});
 if(!categories.includes(category as any))return res.status(400).json({error:'Invalid lost and found category.'});
 const session=await mongoose.startSession();
 try{
  let item:any=null;
  await session.withTransaction(async()=>{
   const id='lostfound_'+crypto.randomUUID();
   const created=await SchoolLostFoundModel.create([{
    item_id:id,item_name:itemName,description:clean(req.body?.description,1000),category,location_found:location,date_found:date,
    notes:clean(req.body?.notes,1000),status:'Found',claimed_by:'',claim_contact:'',
    recorded_by_user_id:req.user!.id,recorded_by_name:req.user!.name||'School Admin',
   }],{session});
   item=created[0];
   await audit(session,req,'Recorded found item',id,itemName+' · '+location);
  });
  return res.status(201).json({success:true,item:dto(item)});
 }catch{return res.status(500).json({error:'Unable to save lost and found record. No changes were committed.'});}
 finally{await session.endSession();}
});
schoolLostFoundRouter.patch('/admin/lost-and-found/:id',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 res.set('Cache-Control','private, no-store');if(!ready(res))return;
 const status=clean(req.body?.status,20);if(!statuses.includes(status as any))return res.status(400).json({error:'Invalid item status.'});
 const claimedBy=clean(req.body?.claimed_by,120),contact=clean(req.body?.claim_contact,80);
 if(status==='Claimed'&&!claimedBy)return res.status(400).json({error:'Claimant name is required when marking an item claimed.'});
 if(status==='Claimed'&&contact&&!(/^[+0-9()\-\s]+$/.test(contact)&&contact.replace(/\D/g,'').length>=7&&contact.replace(/\D/g,'').length<=15)&&! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact))return res.status(400).json({error:'Provide a valid claim contact phone number or email.'});
 const session=await mongoose.startSession();
 try{
  let item:any=null;
  await session.withTransaction(async()=>{
   const id=clean(req.params.id,120),current=await SchoolLostFoundModel.findOne({item_id:id}).session(session);
   if(!current)throw Object.assign(new Error('Lost and found item not found.'),{status:404});
   if(!transitions[current.status]?.includes(status))throw Object.assign(new Error('This lost and found status transition is not allowed.'),{status:409});
   item=await SchoolLostFoundModel.findOneAndUpdate({item_id:id,status:current.status},{$set:{
    status,claimed_by:status==='Claimed'?claimedBy:'',claim_contact:status==='Claimed'?contact:'',
   }},{new:true,runValidators:true,session});
   if(!item)throw Object.assign(new Error('This item has already changed.'),{status:409});
   await audit(session,req,'Updated lost and found status',id,item.item_name+' · '+status);
  });
  return res.json({success:true,item:dto(item)});
 }catch(error:any){if(error?.status)return res.status(error.status).json({error:error.message});return res.status(500).json({error:'Unable to update item status. No changes were committed.'});}
 finally{await session.endSession();}
});
schoolLostFoundRouter.delete('/admin/lost-and-found/:id',authenticateToken,requireExactRole(['admin','super_admin']),async(req:AuthenticatedRequest,res:Response)=>{
 res.set('Cache-Control','private, no-store');if(!ready(res))return;
 const id=clean(req.params.id,120);if(!id)return res.status(400).json({error:'Invalid item ID.'});
 const session=await mongoose.startSession();
 try{
  await session.withTransaction(async()=>{
   const row=await SchoolLostFoundModel.findOneAndDelete({item_id:id},{session});
   if(!row)throw Object.assign(new Error('Lost and found item not found.'),{status:404});
   await audit(session,req,'Deleted lost and found item',id,row.item_name);
  });
  return res.json({success:true});
 }catch(error:any){if(error?.status)return res.status(error.status).json({error:error.message});return res.status(500).json({error:'Unable to delete lost and found item. No changes were committed.'});}
 finally{await session.endSession();}
});
