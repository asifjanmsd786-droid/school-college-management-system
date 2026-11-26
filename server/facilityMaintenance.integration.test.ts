import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { router } from './routes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { FacilityMaintenanceRequestModel } from './models/FacilityMaintenanceRequest.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME='school_management_integration_test';
const TEST_DATABASE_NAME=`school_mgmt_it_facility_${process.pid}`;
const mongoUri=process.env.MONGODB_TEST_URI || '';
let server:any, baseUrl='';
function token(user:{id:string;email:string;role:'admin'|'super_admin'|'teacher';name:string}) { return generateToken(user); }
async function request(path:string,auth:string,init:{method?:string;body?:unknown}={}) {
  const response=await fetch(baseUrl+path,{method:init.method||'GET',headers:{Authorization:'Bearer '+auth,...(init.body===undefined?{}:{'Content-Type':'application/json'})},...(init.body===undefined?{}:{body:JSON.stringify(init.body)})});
  const raw=await response.text(); let body:any=null; try{body=raw?JSON.parse(raw):null;}catch{body=raw;}
  return {status:response.status,body,cacheControl:response.headers.get('cache-control')||''};
}
before(async()=>{
  if(!mongoUri) throw new Error('MONGODB_TEST_URI is required for the real MongoDB integration suite.');
  const parsed=new URL(mongoUri);
  if(!['127.0.0.1','localhost'].includes(parsed.hostname)||parsed.pathname.substring(1)!==BASE_TEST_DATABASE_NAME) throw new Error('Facility maintenance tests may only use the dedicated localhost test database.');
  if(!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32) throw new Error('A dedicated test JWT_SECRET is required.');
  parsed.pathname='/'+TEST_DATABASE_NAME;await mongoose.connect(parsed.toString());await mongoose.connection.db!.dropDatabase();
  const app=express(); app.use(express.json()); app.use(router); server=app.listen(0,'127.0.0.1');
  await new Promise<void>((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
  baseUrl='http://127.0.0.1:'+server.address().port;
});
after(async()=>{
  if(server) await new Promise<void>((resolve,reject)=>server.close((err:Error|undefined)=>err?reject(err):resolve()));
  if(mongoose.connection.readyState===1){await mongoose.connection.db!.dropDatabase();await mongoose.disconnect();}
});
test('facility maintenance is admin-only and enforces completion workflow',async()=>{
  const admin=await UserModel.create({record_id:'FACILITY-ADMIN',email:'facility.admin@example.test',password_hash:'test-only',name:'Facility Admin',role:'admin',status:'active'});
  const teacher=await UserModel.create({record_id:'FACILITY-TEACHER',email:'facility.teacher@example.test',password_hash:'test-only',name:'Facility Teacher',role:'teacher',status:'active'});
  const adminToken=token({id:admin.record_id!,email:admin.email,role:'admin',name:admin.name});
  const teacherToken=token({id:teacher.record_id!,email:teacher.email,role:'teacher',name:teacher.name});
  assert.equal((await request('/admin/facility-maintenance',teacherToken)).status,403);
  assert.equal((await request('/admin/facility-maintenance?status=Unknown',adminToken)).status,400,'Invalid status filters must be rejected.');
  assert.equal((await request('/admin/facility-maintenance',adminToken,{method:'POST',body:{title:'X',category:'Electrical',location:'Room 2',description:'Short',priority:'Urgent'}})).status,400);
  const originalAuditCreate=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated facility create audit failure');};
  try{
    const failedCreate=await request('/admin/facility-maintenance',adminToken,{method:'POST',body:{title:'Audit rollback fan',category:'Electrical',location:'Room 2',description:'This maintenance record must roll back.',priority:'High'}});
    assert.equal(failedCreate.status,500);
  }finally{(AuditLogModel as any).create=originalAuditCreate;}
  assert.equal(await FacilityMaintenanceRequestModel.countDocuments({title:'Audit rollback fan'}),0,'Failed audit must roll back maintenance creation.');
  const created=await request('/admin/facility-maintenance',adminToken,{method:'POST',body:{title:'Repair classroom fan',category:'Electrical',location:'Room 2',description:'Ceiling fan is not working and needs inspection.',priority:'High',assigned_to:'Maintenance Team'}});
  assert.equal(created.status,201,JSON.stringify(created.body));
  assert.match(created.cacheControl,/no-store/i);
  const id=created.body.request.request_id;
  assert.equal(created.body.request.status,'Open');
  const queue=await request('/admin/facility-maintenance',adminToken);
  assert.match(queue.cacheControl,/no-store/i);
  assert.equal((await request('/admin/facility-maintenance/'+id,adminToken,{method:'PATCH',body:{status:'Completed',resolution_note:'Repaired and tested.'}})).status,409,'Open requests must first move to InProgress.');
  const originalAuditForUpdate=(AuditLogModel as any).create;
  (AuditLogModel as any).create=async()=>{throw new Error('simulated facility update audit failure');};
  try{
    const failedStart=await request('/admin/facility-maintenance/'+id,adminToken,{method:'PATCH',body:{status:'InProgress',assigned_to:'Maintenance Team'}});
    assert.equal(failedStart.status,500);
  }finally{(AuditLogModel as any).create=originalAuditForUpdate;}
  assert.equal((await FacilityMaintenanceRequestModel.findOne({request_id:id}).lean())?.status,'Open','Failed audit must roll back status change.');
  const started=await request('/admin/facility-maintenance/'+id,adminToken,{method:'PATCH',body:{status:'InProgress',assigned_to:'Maintenance Team'}});
  assert.equal(started.status,200);
  const completedWithoutAssignee=await request('/admin/facility-maintenance/'+id,adminToken,{method:'PATCH',body:{status:'Completed',resolution_note:'Completed without changing the assignee.'}});
  assert.equal(completedWithoutAssignee.status,200);
  assert.equal(completedWithoutAssignee.body.request.assigned_to,'Maintenance Team','Omitting assigned_to must preserve the existing assignee.');
  (AuditLogModel as any).create=async()=>{throw new Error('simulated facility completion audit failure');};
  try{
    const failedComplete=await request('/admin/facility-maintenance/'+id,adminToken,{method:'PATCH',body:{status:'Completed',resolution_note:'Repair attempted.'}});
    assert.equal(failedComplete.status,500);
  }finally{(AuditLogModel as any).create=originalAuditForUpdate;}
  assert.equal((await FacilityMaintenanceRequestModel.findOne({request_id:id}).lean())?.status,'InProgress');
  const completeAttempts=await Promise.all([
    request('/admin/facility-maintenance/'+id,adminToken,{method:'PATCH',body:{status:'Completed',resolution_note:'Repaired and tested.'}}),
    request('/admin/facility-maintenance/'+id,adminToken,{method:'PATCH',body:{status:'Completed',resolution_note:'Concurrent completion.'}}),
  ]);
  assert.deepEqual(completeAttempts.map(result=>result.status).sort((a,b)=>a-b),[200,409],JSON.stringify(completeAttempts));
  const completed=await FacilityMaintenanceRequestModel.findOne({request_id:id}).lean();
  assert.equal(completed?.status,'Completed'); assert.ok(completed?.completed_at);
  assert.equal((await request('/admin/facility-maintenance/'+id,adminToken,{method:'PATCH',body:{status:'Open'}})).status,409);
});
