import express, { type Response } from 'express';
import mongoose from 'mongoose';
import { authenticateToken, requireRole, type AuthenticatedRequest } from './auth.ts';
import { TransportVehicleModel, TransportRouteModel, TransportAssignmentModel, StudentModel, AuditLogModel } from './models/index.ts';

export const transportRouter=express.Router();
transportRouter.use(authenticateToken,requireRole(['super_admin','admin']));
const clean=(v:unknown,max=140)=>String(v??'').trim().slice(0,max);
const id=(p:string)=>p+'_'+Date.now()+'_'+Math.random().toString(36).slice(2,8);
const ready=(res:Response)=>{if(mongoose.connection.readyState===1)return true;res.status(503).json({error:'Transport service unavailable: database offline.'});return false;};
async function audit(req:AuthenticatedRequest,action:string,target:string,details:string){
 await AuditLogModel.create({user_id:req.user?.id||'unknown',user_name:req.user?.name||'Administrator',user_role:req.user?.role||'admin',action,target_type:target,details,timestamp:new Date().toISOString()});
}
transportRouter.get('/overview',async(_req,res)=>{if(!ready(res))return;try{
 const [vehicles,routes,assignments]=await Promise.all([
  TransportVehicleModel.find({active:true}).sort({registration_no:1}).limit(500).lean(),
  TransportRouteModel.find({active:true}).sort({name:1}).limit(500).lean(),
  TransportAssignmentModel.find({status:'Active'}).sort({student_name:1}).limit(5000).lean()
 ]);
 return res.json({vehicles,routes,assignments});
}catch{return res.status(500).json({error:'Unable to load transport records.'});}});
transportRouter.post('/vehicles',async(req:AuthenticatedRequest,res)=>{if(!ready(res))return;try{
 const registration=clean(req.body?.registration_no,30).toUpperCase(),type=clean(req.body?.vehicle_type,60),driver=clean(req.body?.driver_name,100),phone=clean(req.body?.driver_phone,30),capacity=Number(req.body?.capacity);
 if(!registration||!type||!driver||!Number.isInteger(capacity)||capacity<1||capacity>200)return res.status(400).json({error:'Registration, vehicle type, driver name and valid capacity are required.'});
 const row=await TransportVehicleModel.create({vehicle_id:id('veh'),registration_no:registration,vehicle_type:type,driver_name:driver,driver_phone:phone,capacity,active:true});
 await audit(req,'TRANSPORT_VEHICLE_CREATED','TransportVehicle',`Added vehicle ${registration}.`);return res.status(201).json(row);
}catch(e:any){return res.status(e?.code===11000?409:500).json({error:e?.code===11000?'Vehicle registration already exists.':'Unable to add vehicle.'});}});
transportRouter.post('/routes',async(req:AuthenticatedRequest,res)=>{if(!ready(res))return;try{
 const name=clean(req.body?.name,100),area=clean(req.body?.area,120),vehicleId=clean(req.body?.vehicle_id,100),fee=Number(req.body?.monthly_fee);
 const points=Array.isArray(req.body?.pickup_points)?req.body.pickup_points.map((x:unknown)=>clean(x,100)).filter(Boolean).slice(0,40):[];
 if(!name||!vehicleId||!points.length||!Number.isFinite(fee)||fee<0)return res.status(400).json({error:'Route name, vehicle, at least one pickup point and a valid monthly fee are required.'});
 const vehicle=await TransportVehicleModel.findOne({vehicle_id:vehicleId,active:true}).lean();if(!vehicle)return res.status(404).json({error:'Active vehicle not found.'});
 const row=await TransportRouteModel.create({route_id:id('route'),name,area,pickup_points:points,monthly_fee:fee,vehicle_id:vehicleId,vehicle_label:vehicle.registration_no,active:true,active_assignments_count:0});
 await audit(req,'TRANSPORT_ROUTE_CREATED','TransportRoute',`Created route ${name}.`);return res.status(201).json(row);
}catch{return res.status(500).json({error:'Unable to create route.'});}});
transportRouter.post('/assignments',async(req:AuthenticatedRequest,res)=>{
 if(!ready(res))return;
 let reservedRouteId='';
 try{
  const studentId=clean(req.body?.student_id,100),routeId=clean(req.body?.route_id,100),point=clean(req.body?.pickup_point,100);
  if(!studentId||!routeId||!point)return res.status(400).json({error:'Student, route and pickup point are required.'});
  const student=await StudentModel.findOne({$or:[{record_id:studentId},{_id:mongoose.Types.ObjectId.isValid(studentId)?studentId:undefined}].filter(x=>Object.values(x)[0]!==undefined)}).lean();
  if(!student||student.academic_status!=='Active')return res.status(404).json({error:'Active student record not found.'});
  const route=await TransportRouteModel.findOne({route_id:routeId,active:true}).lean();
  if(!route||!route.pickup_points.includes(point))return res.status(400).json({error:'Choose a valid active route and one of its pickup points.'});
  const vehicle=await TransportVehicleModel.findOne({vehicle_id:route.vehicle_id,active:true}).lean();
  if(!vehicle)return res.status(409).json({error:'Route vehicle is inactive.'});
  // Reserve one seat atomically so concurrent assignments cannot exceed vehicle capacity.
  const reserved=await TransportRouteModel.findOneAndUpdate(
   {route_id:routeId,active:true,active_assignments_count:{$lt:vehicle.capacity}},
   {$inc:{active_assignments_count:1}},
   {new:true}
  ).lean();
  if(!reserved)return res.status(409).json({error:'Vehicle capacity reached. Increase capacity or choose another route.'});
  reservedRouteId=routeId;
  const studentKey=String(student.record_id||student._id);
  const row=await TransportAssignmentModel.create({assignment_id:id('ta'),student_id:studentKey,student_name:student.full_name,admission_no:student.admission_no||'',class_name:student.class_name||'',section:student.section||'',route_id:routeId,route_name:route.name,pickup_point:point,status:'Active'});
  reservedRouteId='';
  await audit(req,'TRANSPORT_STUDENT_ASSIGNED','TransportAssignment',`Assigned ${student.full_name} to ${route.name}.`);
  return res.status(201).json(row);
 }catch(e:any){
  if(reservedRouteId)await TransportRouteModel.updateOne({route_id:reservedRouteId,active_assignments_count:{$gt:0}},{$inc:{active_assignments_count:-1}}).catch(()=>undefined);
  return res.status(e?.code===11000?409:500).json({error:e?.code===11000?'Student already has an active transport assignment.':'Unable to assign student.'});
 }
});
transportRouter.post('/assignments/:id/cancel',async(req:AuthenticatedRequest,res)=>{if(!ready(res))return;try{
 const row=await TransportAssignmentModel.findOneAndUpdate({assignment_id:req.params.id,status:'Active'},{$set:{status:'Inactive'}},{returnDocument:'after'});
 if(!row)return res.status(404).json({error:'Active assignment not found.'});
 await TransportRouteModel.updateOne({route_id:row.route_id,active_assignments_count:{$gt:0}},{$inc:{active_assignments_count:-1}});
 await audit(req,'TRANSPORT_ASSIGNMENT_CANCELLED','TransportAssignment',`Cancelled transport for ${row.student_name}.`);return res.json({success:true,message:'Transport assignment cancelled.'});
}catch{return res.status(500).json({error:'Unable to cancel assignment.'});}});
