import express, { type Response } from 'express';
import mongoose, { type ClientSession } from 'mongoose';
import crypto from 'node:crypto';
import { authenticateToken, requireRole, type AuthenticatedRequest } from './auth.ts';
import { TransportVehicleModel, TransportRouteModel, TransportAssignmentModel, StudentModel, AuditLogModel } from './models/index.ts';

export const transportRouter=express.Router();
transportRouter.use((_req,res,next)=>{res.set('Cache-Control','private, no-store');next();});
transportRouter.use(authenticateToken,requireRole(['super_admin','admin']));
const clean=(v:unknown,max=140)=>String(v??'').trim().slice(0,max);
const id=(p:string)=>p+'_'+crypto.randomUUID();
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Transport service unavailable: database offline. No changes were saved.'});return false;};
class TransportOperationError extends Error{constructor(public status:number,message:string){super(message);}}
async function audit(session:ClientSession,req:AuthenticatedRequest,action:string,target:string,details:string){
 await AuditLogModel.create([{user_id:req.user?.id||'unknown',user_name:req.user?.name||'Administrator',user_role:req.user?.role||'admin',action,target_type:target,details,timestamp:new Date().toISOString()}],{session});
}
function fail(res:Response,error:any,fallback:string){
 const status=error instanceof TransportOperationError?error.status:error?.code===11000?409:500;
 const message=error instanceof TransportOperationError?error.message:error?.code===11000?'A duplicate active transport record already exists.':fallback;
 return res.status(status).json({error:message});
}
transportRouter.get('/overview',async(_req,res)=>{
 if(!ready(res))return;
 try{
  const [vehicles,routes,assignments]=await Promise.all([
   TransportVehicleModel.find({active:true}).sort({registration_no:1}).limit(500).lean(),
   TransportRouteModel.find({active:true}).sort({name:1}).limit(500).lean(),
   TransportAssignmentModel.find({status:'Active'}).sort({student_name:1}).limit(5000).lean()
  ]);
  return res.json({vehicles,routes,assignments});
 }catch{return res.status(500).json({error:'Unable to load transport records.'});}
});
transportRouter.post('/vehicles',async(req:AuthenticatedRequest,res)=>{
 if(!ready(res))return;
 const registration=clean(req.body?.registration_no,30).toUpperCase(),type=clean(req.body?.vehicle_type,60),driver=clean(req.body?.driver_name,100),phone=clean(req.body?.driver_phone,30),capacity=Number(req.body?.capacity);
 if(!registration||!type||!driver||!Number.isInteger(capacity)||capacity<1||capacity>200)return res.status(400).json({error:'Registration, vehicle type, driver name and valid capacity are required.'});
 const session=await mongoose.startSession();
 try{
  let row:any=null;
  await session.withTransaction(async()=>{
   const created=await TransportVehicleModel.create([{vehicle_id:id('veh'),registration_no:registration,vehicle_type:type,driver_name:driver,driver_phone:phone,capacity,active:true}],{session});
   row=created[0];
   await audit(session,req,'TRANSPORT_VEHICLE_CREATED','TransportVehicle','Added vehicle '+registration+'.');
  });
  return res.status(201).json(row);
 }catch(error:any){return fail(res,error,'Unable to add vehicle. No changes were committed.');}
 finally{await session.endSession();}
});
transportRouter.post('/routes',async(req:AuthenticatedRequest,res)=>{
 if(!ready(res))return;
 const name=clean(req.body?.name,100),area=clean(req.body?.area,120),vehicleId=clean(req.body?.vehicle_id,100),fee=Number(req.body?.monthly_fee);
 const points=Array.isArray(req.body?.pickup_points)?req.body.pickup_points.map((x:unknown)=>clean(x,100)).filter(Boolean).slice(0,40):[];
 if(!name||!vehicleId||!points.length||!Number.isFinite(fee)||fee<0)return res.status(400).json({error:'Route name, vehicle, at least one pickup point and a valid monthly fee are required.'});
 const session=await mongoose.startSession();
 try{
  let row:any=null;
  await session.withTransaction(async()=>{
   const vehicle=await TransportVehicleModel.findOne({vehicle_id:vehicleId,active:true}).session(session).lean();
   if(!vehicle)throw new TransportOperationError(404,'Active vehicle not found.');
   const created=await TransportRouteModel.create([{route_id:id('route'),name,area,pickup_points:points,monthly_fee:fee,vehicle_id:vehicleId,vehicle_label:vehicle.registration_no,active:true,active_assignments_count:0}],{session});
   row=created[0];
   await audit(session,req,'TRANSPORT_ROUTE_CREATED','TransportRoute','Created route '+name+'.');
  });
  return res.status(201).json(row);
 }catch(error:any){return fail(res,error,'Unable to create route. No changes were committed.');}
 finally{await session.endSession();}
});
transportRouter.put('/vehicles/:id',async(req:AuthenticatedRequest,res)=>{
 if(!ready(res))return;
 const vehicleId=clean(req.params.id,100),registration=clean(req.body?.registration_no,30).toUpperCase(),type=clean(req.body?.vehicle_type,60),driver=clean(req.body?.driver_name,100),phone=clean(req.body?.driver_phone,30),capacity=Number(req.body?.capacity);
 if(!vehicleId||!registration||!type||!driver||!Number.isInteger(capacity)||capacity<1||capacity>200)return res.status(400).json({error:'Registration, vehicle type, driver name and valid capacity are required.'});
 const session=await mongoose.startSession();
 try{
  let row:any=null;
  await session.withTransaction(async()=>{
   const current=await TransportVehicleModel.findOne({vehicle_id:vehicleId,active:true}).session(session).lean();
   if(!current)throw new TransportOperationError(404,'Active vehicle not found.');
   const route=await TransportRouteModel.findOne({vehicle_id:vehicleId,active:true}).session(session).lean();
   if(route){
    const occupied=Number(route.active_assignments_count||0);
    if(occupied>capacity)throw new TransportOperationError(409,'Capacity cannot be lower than the number of active student assignments.');
    // Serialize capacity edits with assignment reservations, which also update this route document.
    const capacityGuard=await TransportRouteModel.findOneAndUpdate(
     {route_id:route.route_id,active:true,active_assignments_count:occupied},
     {$inc:{capacity_revision:1}},
     {new:true,session},
    ).lean();
    if(!capacityGuard)throw new TransportOperationError(409,'Student assignments changed during this update. Refresh and try again.');
   }
   row=await TransportVehicleModel.findOneAndUpdate(
    {vehicle_id:vehicleId,active:true},
    {$set:{registration_no:registration,vehicle_type:type,driver_name:driver,driver_phone:phone,capacity}},
    {new:true,runValidators:true,session},
   );
   if(!row)throw new TransportOperationError(404,'Active vehicle not found.');
   if(route){
    await TransportRouteModel.updateOne(
     {route_id:route.route_id,active:true},
     {$set:{vehicle_label:registration}},
     {session},
    );
   }
   await audit(session,req,'TRANSPORT_VEHICLE_UPDATED','TransportVehicle','Updated vehicle '+registration+'.');
  });
  return res.json(row);
 }catch(error:any){return fail(res,error,'Unable to update vehicle. No changes were committed.');}
 finally{await session.endSession();}
});

transportRouter.put('/routes/:id',async(req:AuthenticatedRequest,res)=>{
 if(!ready(res))return;
 const routeId=clean(req.params.id,100),name=clean(req.body?.name,100),area=clean(req.body?.area,120),fee=Number(req.body?.monthly_fee);
 const points=Array.isArray(req.body?.pickup_points)?[...new Set(req.body.pickup_points.map((x:unknown)=>clean(x,100)).filter(Boolean))].slice(0,40):[];
 if(!routeId||!name||!points.length||!Number.isFinite(fee)||fee<0)return res.status(400).json({error:'Route name, at least one pickup point and a valid non-negative monthly fee are required.'});
 const session=await mongoose.startSession();
 try{
  let row:any=null;
  await session.withTransaction(async()=>{
   const current=await TransportRouteModel.findOne({route_id:routeId,active:true}).session(session).lean();
   if(!current)throw new TransportOperationError(404,'Active route not found.');
   const activeAssignments=await TransportAssignmentModel.find({route_id:routeId,status:'Active'}).select('pickup_point').session(session).lean();
   const usedPoints=new Set(activeAssignments.map((assignment:any)=>String(assignment.pickup_point||'')));
   const removedPoints=[...usedPoints].filter(point=>point&&!points.includes(point));
   if(removedPoints.length)throw new TransportOperationError(409,'Pickup points cannot be removed while active students are assigned to them: '+removedPoints.join(', ')+'.');
   row=await TransportRouteModel.findOneAndUpdate(
    {route_id:routeId,active:true},
    {$set:{name,area,pickup_points:points,monthly_fee:fee}},
    {new:true,runValidators:true,session},
   );
   if(!row)throw new TransportOperationError(404,'Active route not found.');
   await TransportAssignmentModel.updateMany(
    {route_id:routeId,status:'Active'},
    {$set:{route_name:name}},
    {session},
   );
   await audit(session,req,'TRANSPORT_ROUTE_UPDATED','TransportRoute','Updated route '+name+'.');
  });
  return res.json(row);
 }catch(error:any){return fail(res,error,'Unable to update route. No changes were committed.');}
 finally{await session.endSession();}
});

transportRouter.post('/assignments',async(req:AuthenticatedRequest,res)=>{
 if(!ready(res))return;
 const studentId=clean(req.body?.student_id,100),routeId=clean(req.body?.route_id,100),point=clean(req.body?.pickup_point,100);
 if(!studentId||!routeId||!point)return res.status(400).json({error:'Student, route and pickup point are required.'});
 const session=await mongoose.startSession();
 try{
  let row:any=null;
  await session.withTransaction(async()=>{
   const studentClauses:Record<string,unknown>[]=[{record_id:studentId},{admission_no:studentId}];
   if(mongoose.Types.ObjectId.isValid(studentId))studentClauses.push({_id:new mongoose.Types.ObjectId(studentId)});
   const student=await StudentModel.findOne({$or:studentClauses}).session(session).lean();
   if(!student||student.academic_status!=='Active')throw new TransportOperationError(404,'Active student record not found.');
   const route=await TransportRouteModel.findOne({route_id:routeId,active:true}).session(session).lean();
   if(!route||!route.pickup_points.includes(point))throw new TransportOperationError(400,'Choose a valid active route and one of its pickup points.');
   const vehicle=await TransportVehicleModel.findOne({vehicle_id:route.vehicle_id,active:true}).session(session).lean();
   if(!vehicle)throw new TransportOperationError(409,'Route vehicle is inactive.');
   const reserved=await TransportRouteModel.findOneAndUpdate(
    {route_id:routeId,active:true,active_assignments_count:{$lt:vehicle.capacity}},
    {$inc:{active_assignments_count:1}},
    {new:true,session},
   ).lean();
   if(!reserved)throw new TransportOperationError(409,'Vehicle capacity reached. Increase capacity or choose another route.');
   const studentKey=String(student.record_id||student._id);
   const created=await TransportAssignmentModel.create([{
    assignment_id:id('ta'),student_id:studentKey,student_name:student.full_name,
    admission_no:student.admission_no||'',class_name:student.class_name||'',section:student.section||'',
    route_id:routeId,route_name:route.name,pickup_point:point,status:'Active',
   }],{session});
   row=created[0];
   await audit(session,req,'TRANSPORT_STUDENT_ASSIGNED','TransportAssignment','Assigned '+student.full_name+' to '+route.name+'.');
  });
  return res.status(201).json(row);
 }catch(error:any){return fail(res,error,'Unable to assign student. No changes were committed.');}
 finally{await session.endSession();}
});
transportRouter.post('/assignments/:id/cancel',async(req:AuthenticatedRequest,res)=>{
 if(!ready(res))return;
 const session=await mongoose.startSession();
 try{
  let row:any=null;
  await session.withTransaction(async()=>{
   row=await TransportAssignmentModel.findOneAndUpdate(
    {assignment_id:clean(req.params.id,100),status:'Active'},
    {$set:{status:'Inactive'}},
    {new:true,session},
   );
   if(!row)throw new TransportOperationError(404,'Active assignment not found.');
   const route=await TransportRouteModel.findOneAndUpdate(
    {route_id:row.route_id,active_assignments_count:{$gt:0}},
    {$inc:{active_assignments_count:-1}},
    {new:true,session},
   );
   if(!route)throw new TransportOperationError(409,'Route capacity could not be reconciled. Cancellation was not saved.');
   await audit(session,req,'TRANSPORT_ASSIGNMENT_CANCELLED','TransportAssignment','Cancelled transport for '+row.student_name+'.');
  });
  return res.json({success:true,message:'Transport assignment cancelled.'});
 }catch(error:any){return fail(res,error,'Unable to cancel assignment. No changes were committed.');}
 finally{await session.endSession();}
});
