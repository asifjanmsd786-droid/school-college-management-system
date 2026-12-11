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
   TransportVehicleModel.find({active:true}).select('-capacity_lock').sort({registration_no:1}).limit(500).lean(),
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
  const responseRow=row.toObject();
  delete responseRow.capacity_lock;
  return res.status(201).json(responseRow);
 }catch(error:any){return fail(res,error,'Unable to add vehicle. No changes were committed.');}
 finally{await session.endSession();}
});
transportRouter.patch('/vehicles/:id',async(req:AuthenticatedRequest,res)=>{
 if(!ready(res))return;
 const registration=req.body?.registration_no===undefined?undefined:clean(req.body.registration_no,30).toUpperCase();
 const type=req.body?.vehicle_type===undefined?undefined:clean(req.body.vehicle_type,60);
 const driver=req.body?.driver_name===undefined?undefined:clean(req.body.driver_name,100);
 const phone=req.body?.driver_phone===undefined?undefined:clean(req.body.driver_phone,30);
 const capacity=req.body?.capacity===undefined?undefined:Number(req.body.capacity);
 if(registration===undefined&&type===undefined&&driver===undefined&&phone===undefined&&capacity===undefined){
  return res.status(400).json({error:'At least one vehicle field must be provided for an update.'});
 }
 if(registration!==undefined&&!registration||type!==undefined&&!type||driver!==undefined&&!driver||
    capacity!==undefined&&(!Number.isInteger(capacity)||capacity<1||capacity>200)){
  return res.status(400).json({error:'Provide valid registration, vehicle type, driver details and a seat capacity between 1 and 200.'});
 }
 const session=await mongoose.startSession();
 try{
  let vehicle:any=null;
  await session.withTransaction(async()=>{
   vehicle=await TransportVehicleModel.findOneAndUpdate(
    {vehicle_id:clean(req.params.id,100),active:true},
    {$inc:{capacity_lock:1}},
    {new:true,session}
   );
   if(!vehicle)throw new TransportOperationError(404,'Active vehicle not found.');
   if(capacity!==undefined){
    const routes=await TransportRouteModel.find({vehicle_id:vehicle.vehicle_id,active:true}).select({route_id:1}).session(session).lean();
    const routeIds=routes.map(item=>item.route_id);
    const occupied=await TransportAssignmentModel.countDocuments({route_id:{$in:routeIds},status:'Active'}).session(session);
    if(capacity<occupied)throw new TransportOperationError(409,'Seat capacity cannot be lower than the current active student occupancy.');
    vehicle.capacity=capacity;
   }
   if(registration!==undefined)vehicle.registration_no=registration;
   if(type!==undefined)vehicle.vehicle_type=type;
   if(driver!==undefined)vehicle.driver_name=driver;
   if(phone!==undefined)vehicle.driver_phone=phone;
   await vehicle.save({session});
   if(registration!==undefined){
    await TransportRouteModel.updateMany({vehicle_id:vehicle.vehicle_id},{$set:{vehicle_label:registration}},{session});
   }
   await audit(session,req,'TRANSPORT_VEHICLE_UPDATED','TransportVehicle','Updated vehicle '+vehicle.registration_no+'.');
  });
  const responseRow=vehicle.toObject();delete responseRow.capacity_lock;
  return res.json(responseRow);
 }catch(error:any){return fail(res,error,'Unable to update vehicle. No changes were committed.');}
 finally{await session.endSession();}
});
transportRouter.delete('/vehicles/:id',async(req:AuthenticatedRequest,res)=>{
 if(!ready(res))return;
 const session=await mongoose.startSession();
 try{
  await session.withTransaction(async()=>{
   const vehicle=await TransportVehicleModel.findOneAndUpdate(
    {vehicle_id:clean(req.params.id,100),active:true},
    {$inc:{capacity_lock:1}},
    {new:true,session}
   );
   if(!vehicle)throw new TransportOperationError(404,'Active vehicle not found.');
   const activeRoute=await TransportRouteModel.findOne({vehicle_id:vehicle.vehicle_id,active:true}).session(session).select('route_id').lean();
   if(activeRoute)throw new TransportOperationError(409,'Archive all active routes using this vehicle before archiving the vehicle.');
   vehicle.active=false;
   await vehicle.save({session});
   await audit(session,req,'TRANSPORT_VEHICLE_ARCHIVED','TransportVehicle','Archived vehicle '+vehicle.registration_no+'.');
  });
  return res.json({success:true,message:'Vehicle archived.'});
 }catch(error:any){return fail(res,error,'Unable to archive vehicle. No changes were committed.');}
 finally{await session.endSession();}
});
transportRouter.post('/routes',async(req:AuthenticatedRequest,res)=>{
 if(!ready(res))return;
 const name=clean(req.body?.name,100),area=clean(req.body?.area,120),vehicleId=clean(req.body?.vehicle_id,100),fee=Number(req.body?.monthly_fee);
 const rawPoints=Array.isArray(req.body?.pickup_points)?req.body.pickup_points.map((x:unknown)=>clean(x,100)).filter(Boolean):[];
 const points=rawPoints.filter((value:string,index:number)=>rawPoints.findIndex((other:string)=>other.toLowerCase()===value.toLowerCase())===index).slice(0,40);
 if(!name||!vehicleId||!points.length||!Number.isFinite(fee)||fee<0)return res.status(400).json({error:'Route name, vehicle, at least one pickup point and a valid monthly fee are required.'});
 const session=await mongoose.startSession();
 try{
  let row:any=null;
  await session.withTransaction(async()=>{
   const vehicle=await TransportVehicleModel.findOneAndUpdate(
    {vehicle_id:vehicleId,active:true},
    {$inc:{capacity_lock:1}},
    {new:true,session}
   ).lean();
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
 const name=req.body?.name===undefined?undefined:clean(req.body.name,100);
 const area=req.body?.area===undefined?undefined:clean(req.body.area,120);
 const fee=req.body?.monthly_fee===undefined?undefined:Number(req.body.monthly_fee);
 let points:string[]|undefined;
 if(req.body?.pickup_points!==undefined){
  if(Array.isArray(req.body.pickup_points)){
   const cleaned=req.body.pickup_points.map((value:unknown)=>clean(value,100)).filter(Boolean);
   points=cleaned.filter((value:string,index:number)=>cleaned.findIndex((other:string)=>other.toLowerCase()===value.toLowerCase())===index).slice(0,40);
  }else points=[];
 }
 if(name===undefined&&area===undefined&&fee===undefined&&points===undefined){
  return res.status(400).json({error:'At least one route field must be provided for an update.'});
 }
 if(name!==undefined&&!name||fee!==undefined&&(!Number.isFinite(fee)||fee<0)||points!==undefined&&!points.length){
  return res.status(400).json({error:'Provide a valid route name, non-negative monthly fee and at least one pickup point.'});
 }
 const session=await mongoose.startSession();
 try{
  let route:any=null;
  await session.withTransaction(async()=>{
   route=await TransportRouteModel.findOne({route_id:clean(req.params.id,100),active:true}).session(session);
   if(!route)throw new TransportOperationError(404,'Active route not found.');
   const vehicle=await TransportVehicleModel.findOneAndUpdate(
    {vehicle_id:route.vehicle_id,active:true},
    {$inc:{capacity_lock:1}},
    {new:true,session}
   ).lean();
   if(!vehicle)throw new TransportOperationError(409,'Route vehicle is inactive.');
   if(points!==undefined){
    const activeAssignments=await TransportAssignmentModel.find({route_id:route.route_id,status:'Active'}).select('pickup_point').session(session).lean();
    const allowed=new Set(points.map(point=>point.toLowerCase()));
    if(activeAssignments.some(assignment=>!allowed.has(String(assignment.pickup_point).toLowerCase()))){
     throw new TransportOperationError(409,'A pickup point currently used by an assigned student cannot be removed.');
    }
    route.pickup_points=points;
   }
   if(name!==undefined)route.name=name;
   if(area!==undefined)route.area=area;
   if(fee!==undefined)route.monthly_fee=fee;
   await route.save({session});
   await audit(session,req,'TRANSPORT_ROUTE_UPDATED','TransportRoute','Updated route '+route.name+'.');
  });
  return res.json(route);
 }catch(error:any){return fail(res,error,'Unable to update route. No changes were committed.');}
 finally{await session.endSession();}
});
transportRouter.delete('/routes/:id',async(req:AuthenticatedRequest,res)=>{
 if(!ready(res))return;
 const session=await mongoose.startSession();
 try{
  await session.withTransaction(async()=>{
   const route=await TransportRouteModel.findOne({route_id:clean(req.params.id,100),active:true}).session(session);
   if(!route)throw new TransportOperationError(404,'Active route not found.');
   const vehicle=await TransportVehicleModel.findOneAndUpdate(
    {vehicle_id:route.vehicle_id},
    {$inc:{capacity_lock:1}},
    {new:true,session}
   );
   if(!vehicle)throw new TransportOperationError(409,'Route vehicle not found.');
   const activeCount=await TransportAssignmentModel.countDocuments({route_id:route.route_id,status:'Active'}).session(session);
   if(activeCount>0)throw new TransportOperationError(409,'Cancel or move all active student assignments before archiving this route.');
   route.active_assignments_count=0;
   route.active=false;
   await route.save({session});
   await audit(session,req,'TRANSPORT_ROUTE_ARCHIVED','TransportRoute','Archived route '+route.name+'.');
  });
  return res.json({success:true,message:'Route archived.'});
 }catch(error:any){return fail(res,error,'Unable to archive route. No changes were committed.');}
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
   // Lock the shared vehicle record exactly like assignment/cancellation flows do.
   const vehicle=await TransportVehicleModel.findOneAndUpdate(
    {vehicle_id:vehicleId,active:true},
    {$inc:{capacity_lock:1}},
    {new:true,session}
   ).lean();
   if(!vehicle)throw new TransportOperationError(404,'Active vehicle not found.');

   const vehicleRoutes=await TransportRouteModel.find({vehicle_id:vehicleId,active:true})
    .select({route_id:1}).session(session).lean();
   const routeIds=vehicleRoutes.map(item=>item.route_id);
   const occupied=routeIds.length
    ? await TransportAssignmentModel.countDocuments({route_id:{$in:routeIds},status:'Active'}).session(session)
    : 0;
   if(occupied>capacity)throw new TransportOperationError(409,'Capacity cannot be lower than the number of active student assignments across this vehicle.');

   row=await TransportVehicleModel.findOneAndUpdate(
    {vehicle_id:vehicleId,active:true,capacity_lock:vehicle.capacity_lock},
    {$set:{registration_no:registration,vehicle_type:type,driver_name:driver,driver_phone:phone,capacity}},
    {new:true,runValidators:true,session}
   );
   if(!row)throw new TransportOperationError(409,'Vehicle changed during this update. Refresh and try again.');

   if(routeIds.length){
    await TransportRouteModel.updateMany(
     {vehicle_id:vehicleId,active:true},
     {$set:{vehicle_label:registration},$inc:{capacity_revision:1}},
     {session}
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
 const normalizedPoints: string[] = Array.isArray(req.body?.pickup_points)
  ? req.body.pickup_points
     .map((value: unknown): string => clean(value, 100))
     .filter((value: string) => value.length > 0)
  : [];
 const points: string[] = Array.from(new Set<string>(normalizedPoints)).slice(0, 40);
 if(!routeId||!name||!points.length||!Number.isFinite(fee)||fee<0)return res.status(400).json({error:'Route name, at least one pickup point and a valid non-negative monthly fee are required.'});
 const session=await mongoose.startSession();
 try{
  let row:any=null;
  await session.withTransaction(async()=>{
   const current=await TransportRouteModel.findOne({route_id:routeId,active:true}).session(session).lean();
   if(!current)throw new TransportOperationError(404,'Active route not found.');

   // Serialize route edits with assignment creation/cancellation through the shared vehicle lock.
   // Without this lock, a concurrent assignment could commit after the pickup-point check.
   const vehicle=await TransportVehicleModel.findOneAndUpdate(
    {vehicle_id:current.vehicle_id,active:true},
    {$inc:{capacity_lock:1}},
    {new:true,session}
   ).lean();
   if(!vehicle)throw new TransportOperationError(409,'Route vehicle is inactive.');

   const activeAssignments=await TransportAssignmentModel.find({route_id:routeId,status:'Active'}).select('pickup_point').session(session).lean();
   const usedPoints=new Set(activeAssignments.map((assignment:any)=>String(assignment.pickup_point||'').toLowerCase()));
   const allowedPoints=new Set(points.map(point=>point.toLowerCase()));
   const removedPoints=[...usedPoints].filter(point=>point&&!allowedPoints.has(point));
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
   if(mongoose.Types.ObjectId.isValid(studentId)&&/^[a-fA-F0-9]{24}$/.test(studentId))studentClauses.push({_id:new mongoose.Types.ObjectId(studentId)});
   const student=await StudentModel.findOne({$or:studentClauses}).session(session).lean();
   if(!student||student.academic_status!=='Active')throw new TransportOperationError(404,'Active student record not found.');
   const route=await TransportRouteModel.findOne({route_id:routeId,active:true}).session(session).lean();
   if(!route||!route.pickup_points.includes(point))throw new TransportOperationError(400,'Choose a valid active route and one of its pickup points.');

   // All routes assigned to this vehicle serialize through one vehicle document.
   // Transaction write conflicts force concurrent reservations to re-check total occupancy.
   const vehicle=await TransportVehicleModel.findOneAndUpdate(
    {vehicle_id:route.vehicle_id,active:true},
    {$inc:{capacity_lock:1}},
    {new:true,session}
   ).lean();
   if(!vehicle)throw new TransportOperationError(409,'Route vehicle is inactive.');

   const vehicleRoutes=await TransportRouteModel.find({vehicle_id:vehicle.vehicle_id,active:true})
    .select({route_id:1}).session(session).lean();
   const vehicleRouteIds=vehicleRoutes.map(item=>item.route_id);
   const occupied=await TransportAssignmentModel.countDocuments({
    route_id:{$in:vehicleRouteIds},status:'Active'
   }).session(session);
   if(occupied>=vehicle.capacity)throw new TransportOperationError(409,'Vehicle capacity reached across its routes. Increase capacity or choose another vehicle.');

   const studentKey=String(student.record_id||student._id);
   const created=await TransportAssignmentModel.create([{
    assignment_id:id('ta'),student_id:studentKey,student_name:student.full_name,
    admission_no:student.admission_no||'',class_name:student.class_name||'',section:student.section||'',
    route_id:routeId,route_name:route.name,pickup_point:point,status:'Active',
   }],{session});
   row=created[0];
   const routeActiveCount=await TransportAssignmentModel.countDocuments({route_id:routeId,status:'Active'}).session(session);
   await TransportRouteModel.updateOne({route_id:routeId},{$set:{active_assignments_count:routeActiveCount}},{session});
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
  await session.withTransaction(async()=>{
   const existing=await TransportAssignmentModel.findOne({
    assignment_id:clean(req.params.id,100),status:'Active'
   }).session(session).lean();
   if(!existing)throw new TransportOperationError(404,'Active assignment not found.');
   const route=await TransportRouteModel.findOne({route_id:existing.route_id}).session(session).lean();
   if(!route)throw new TransportOperationError(409,'Transport route not found.');

   // Cancellation uses the same vehicle lock as assignment creation.
   const vehicle=await TransportVehicleModel.findOneAndUpdate(
    {vehicle_id:route.vehicle_id},
    {$inc:{capacity_lock:1}},
    {new:true,session}
   ).lean();
   if(!vehicle)throw new TransportOperationError(409,'Transport vehicle not found.');

   const row=await TransportAssignmentModel.findOneAndUpdate(
    {assignment_id:clean(req.params.id,100),status:'Active'},
    {$set:{status:'Inactive'}},
    {new:true,session}
   );
   if(!row)throw new TransportOperationError(404,'Active assignment not found.');
   const routeActiveCount=await TransportAssignmentModel.countDocuments({
    route_id:row.route_id,status:'Active'
   }).session(session);
   await TransportRouteModel.updateOne(
    {route_id:row.route_id},
    {$set:{active_assignments_count:routeActiveCount}},
    {session}
   );
   await audit(session,req,'TRANSPORT_ASSIGNMENT_CANCELLED','TransportAssignment','Cancelled transport for '+row.student_name+'.');
  });
  return res.json({success:true,message:'Transport assignment cancelled.'});
 }catch(error:any){return fail(res,error,'Unable to cancel assignment. No changes were committed.');}
 finally{await session.endSession();}
});
