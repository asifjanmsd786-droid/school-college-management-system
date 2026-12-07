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
   TransportVehicleModel.find({}).sort({registration_no:1}).limit(500).lean(),
   TransportRouteModel.find({}).sort({name:1}).limit(500).lean(),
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
transportRouter.patch('/vehicles/:id',async(req:AuthenticatedRequest,res)=>{
 if(!ready(res))return;
 const vehicleId=clean(req.params.id,100),registration=clean(req.body?.registration_no,30).toUpperCase(),type=clean(req.body?.vehicle_type,60),driver=clean(req.body?.driver_name,100),phone=clean(req.body?.driver_phone,30),capacity=Number(req.body?.capacity);
 if(!registration||!type||!driver||!Number.isInteger(capacity)||capacity<1||capacity>200||typeof req.body?.active!=='boolean')return res.status(400).json({error:'Valid registration, vehicle type, driver, capacity and active status are required.'});
 const session=await mongoose.startSession();
 try{
  let row:any=null;
  await session.withTransaction(async()=>{
   // Acquire the same transactional vehicle lock used by assignments, route edits and route creation.
   // This makes deactivation and capacity reductions atomic relative to seat reservations.
   const current=await TransportVehicleModel.findOneAndUpdate(
    {vehicle_id:vehicleId},
    {$inc:{capacity_lock:1}},
    {new:true,session},
   ).lean();
   if(!current)throw new TransportOperationError(404,'Vehicle not found.');
   const routeIds=(await TransportRouteModel.find({vehicle_id:vehicleId}).select({route_id:1}).session(session).lean()).map(x=>x.route_id);
   const occupied=await TransportAssignmentModel.countDocuments({route_id:{$in:routeIds},status:'Active'}).session(session);
   if(capacity<occupied)throw new TransportOperationError(409,'Capacity cannot be lower than '+occupied+' active student assignments.');
   if(req.body.active===false&&occupied>0)throw new TransportOperationError(409,'This vehicle still has '+occupied+' active student assignments. Cancel or transfer them before deactivating the vehicle.');
   row=await TransportVehicleModel.findOneAndUpdate({vehicle_id:vehicleId},{$set:{registration_no:registration,vehicle_type:type,driver_name:driver,driver_phone:phone,capacity,active:req.body.active}},{new:true,runValidators:true,session});
   await audit(session,req,'TRANSPORT_VEHICLE_UPDATED','TransportVehicle','Updated vehicle '+registration+'.');
  });
  return res.json(row);
 }catch(error:any){return fail(res,error,'Unable to update vehicle. No changes were committed.');}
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
   // Route creation shares the vehicle lock with assignment and vehicle-deactivation operations.
   const vehicle=await TransportVehicleModel.findOneAndUpdate({vehicle_id:vehicleId,active:true},{$inc:{capacity_lock:1}},{new:true,session}).lean();
   if(!vehicle)throw new TransportOperationError(404,'Active vehicle not found.');
   const created=await TransportRouteModel.create([{route_id:id('route'),name,area,pickup_points:points,monthly_fee:fee,vehicle_id:vehicleId,vehicle_label:vehicle.registration_no,active:true,active_assignments_count:0}],{session});
   row=created[0];
   await audit(session,req,'TRANSPORT_ROUTE_CREATED','TransportRoute','Created route '+name+'.');
  });
  return res.status(201).json(row);
 }catch(error:any){return fail(res,error,'Unable to create route. No changes were committed.');}
 finally{await session.endSession();}
});
transportRouter.patch('/routes/:id',async(req:AuthenticatedRequest,res)=>{
 if(!ready(res))return;
 const routeId=clean(req.params.id,100),name=clean(req.body?.name,100),area=clean(req.body?.area,120),vehicleId=clean(req.body?.vehicle_id,100),fee=Number(req.body?.monthly_fee);
 const points=Array.isArray(req.body?.pickup_points)?req.body.pickup_points.map((x:unknown)=>clean(x,100)).filter(Boolean).slice(0,40):[];
 if(!name||!vehicleId||!points.length||!Number.isFinite(fee)||fee<0||typeof req.body?.active!=='boolean')return res.status(400).json({error:'Valid route details, vehicle, pickup points, fee and active status are required.'});
 const session=await mongoose.startSession();
 try{
  let row:any=null;
  await session.withTransaction(async()=>{
   const current=await TransportRouteModel.findOne({route_id:routeId}).session(session).lean();
   if(!current)throw new TransportOperationError(404,'Route not found.');
   // Lock the current and destination vehicles in stable order. Assignment creation uses
   // the same per-vehicle lock, preventing route deactivation/moves racing with new assignments.
   const lockIds=[...new Set([current.vehicle_id,vehicleId])].sort();
   let vehicle:any=null;
   for(const lockId of lockIds){
    const isDestination=lockId===vehicleId;
    const locked=await TransportVehicleModel.findOneAndUpdate(
     {vehicle_id:lockId,...(isDestination?{active:true}:{})},
     {$inc:{capacity_lock:1}},
     {new:true,session},
    ).lean();
    if(!locked)throw new TransportOperationError(isDestination?404:409,isDestination?'Choose an active vehicle.':'The route\'s current vehicle could not be locked.');
    if(isDestination)vehicle=locked;
   }
   const occupied=await TransportAssignmentModel.countDocuments({route_id:routeId,status:'Active'}).session(session);
   if(occupied&&vehicleId!==current.vehicle_id)throw new TransportOperationError(409,'A route with active student assignments cannot be moved to another vehicle. Cancel or transfer its assignments first.');
   if(occupied&&req.body.active===false)throw new TransportOperationError(409,'Cancel or transfer active student assignments before deactivating this route.');
   row=await TransportRouteModel.findOneAndUpdate({route_id:routeId},{$set:{name,area,vehicle_id:vehicleId,vehicle_label:vehicle.registration_no,monthly_fee:fee,pickup_points:points,active:req.body.active}},{new:true,runValidators:true,session});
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
   if(mongoose.Types.ObjectId.isValid(studentId)&&/^[a-fA-F0-9]{24}$/.test(studentId))studentClauses.push({_id:new mongoose.Types.ObjectId(studentId)});
   const student=await StudentModel.findOne({$or:studentClauses}).session(session).lean();
   if(!student||student.academic_status!=='Active')throw new TransportOperationError(404,'Active student record not found.');
   const route=await TransportRouteModel.findOne({route_id:routeId,active:true}).session(session).lean();
   if(!route||!route.pickup_points.includes(point))throw new TransportOperationError(400,'Choose a valid active route and one of its pickup points.');
   // Serialize every reservation for this vehicle through a transactional write to its shared document.
   const vehicle=await TransportVehicleModel.findOneAndUpdate({vehicle_id:route.vehicle_id,active:true},{$inc:{capacity_lock:1}},{new:true,session}).lean();
   if(!vehicle)throw new TransportOperationError(409,'Route vehicle is inactive.');
   // Re-read the route after acquiring its vehicle lock. If a concurrent route edit
   // moved/deactivated the route, never create an assignment using the stale route snapshot.
   const lockedRoute=await TransportRouteModel.findOne({route_id:routeId,active:true}).session(session).lean();
   if(!lockedRoute||lockedRoute.vehicle_id!==vehicle.vehicle_id||!lockedRoute.pickup_points.includes(point)){
    throw new TransportOperationError(409,'The route changed while this assignment was being prepared. Refresh the page and try again.');
   }
   // Existing active assignments continue reserving seats even if their route is later deactivated.
   const vehicleRoutes=await TransportRouteModel.find({vehicle_id:vehicle.vehicle_id}).select({route_id:1}).session(session).lean();
   const vehicleRouteIds=vehicleRoutes.map(item=>item.route_id);
   const occupied=await TransportAssignmentModel.countDocuments({route_id:{$in:vehicleRouteIds},status:'Active'}).session(session);
   if(occupied>=vehicle.capacity)throw new TransportOperationError(409,'Vehicle capacity reached across its routes. Increase capacity or choose another vehicle.');
   const studentKey=String(student.record_id||student._id);
   const created=await TransportAssignmentModel.create([{assignment_id:id('ta'),student_id:studentKey,student_name:student.full_name,admission_no:student.admission_no||'',class_name:student.class_name||'',section:student.section||'',route_id:routeId,route_name:lockedRoute.name,pickup_point:point,status:'Active'}],{session});
   row=created[0];
   const routeActiveCount=await TransportAssignmentModel.countDocuments({route_id:routeId,status:'Active'}).session(session);
   await TransportRouteModel.updateOne({route_id:routeId},{$set:{active_assignments_count:routeActiveCount}},{session});
   await audit(session,req,'TRANSPORT_STUDENT_ASSIGNED','TransportAssignment','Assigned '+student.full_name+' to '+lockedRoute.name+'.');
  });
  return res.status(201).json(row);
 }catch(error:any){return fail(res,error,'Unable to assign student. No changes were committed.');}
 finally{await session.endSession();}
});
transportRouter.post('/assignments/:id/cancel',async(req:AuthenticatedRequest,res)=>{
 if(!ready(res))return;
 const session=await mongoose.startSession();
 try{
  await session.withTransaction(async()=>{
   const existing=await TransportAssignmentModel.findOne({assignment_id:clean(req.params.id,100),status:'Active'}).session(session).lean();
   if(!existing)throw new TransportOperationError(404,'Active assignment not found.');
   const route=await TransportRouteModel.findOne({route_id:existing.route_id}).session(session).lean();
   if(!route)throw new TransportOperationError(409,'Transport route not found.');
   // Cancellation uses the same lock as assignment creation to serialize capacity changes.
   const vehicle=await TransportVehicleModel.findOneAndUpdate({vehicle_id:route.vehicle_id},{$inc:{capacity_lock:1}},{new:true,session}).lean();
   if(!vehicle)throw new TransportOperationError(409,'Transport vehicle not found.');
   const row=await TransportAssignmentModel.findOneAndUpdate({assignment_id:clean(req.params.id,100),status:'Active'},{$set:{status:'Inactive'}},{new:true,session});
   if(!row)throw new TransportOperationError(404,'Active assignment not found.');
   const routeActiveCount=await TransportAssignmentModel.countDocuments({route_id:row.route_id,status:'Active'}).session(session);
   await TransportRouteModel.updateOne({route_id:row.route_id},{$set:{active_assignments_count:routeActiveCount}},{session});
   await audit(session,req,'TRANSPORT_ASSIGNMENT_CANCELLED','TransportAssignment','Cancelled transport for '+row.student_name+'.');
  });
  return res.json({success:true,message:'Transport assignment cancelled.'});
 }catch(error:any){return fail(res,error,'Unable to cancel assignment. No changes were committed.');}
 finally{await session.endSession();}
});
