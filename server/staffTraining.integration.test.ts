import test, { before, after } from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { staffTrainingRouter } from './staffTrainingRoutes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { TeacherModel } from './models/Teacher.ts';
import { StaffTrainingModel } from './models/StaffTraining.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_staff_training_${TEST_RUN_ID}`;
const TEST_RUN_ID = randomUUID();
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';
const makeToken = (id: string, role: 'super_admin' | 'teacher') => generateToken({ id, email: id+'@example.test', role, name: role==='teacher'?'Test Teacher':'Test Admin', linked_student_ids: [] });
async function request(path: string, auth: string, init: { method?: string; body?: unknown } = {}) {
 const response = await fetch(baseUrl+path,{method:init.method||'GET',headers:{Authorization:'Bearer '+auth,...(init.body===undefined?{}:{'Content-Type':'application/json'})},...(init.body===undefined?{}:{body:JSON.stringify(init.body)})});
 const raw=await response.text(); let body:any=null; try{body=raw?JSON.parse(raw):null;}catch{body=raw;} return {status:response.status,body,cacheControl:response.headers.get('cache-control')||''};
}
before(async()=>{
 if(!mongoUri)throw new Error('MONGODB_TEST_URI is required for the real MongoDB integration suite.');
 const parsed=new URL(mongoUri); if(!['127.0.0.1','localhost'].includes(parsed.hostname)||parsed.pathname.substring(1)!==BASE_TEST_DATABASE_NAME)throw new Error('Refusing to run staff training tests outside the isolated local integration database.');
 if(!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)throw new Error('A dedicated test JWT_SECRET is required.');
 parsed.pathname='/'+TEST_DATABASE_NAME;await mongoose.connect(parsed.toString());await mongoose.connection.db!.dropDatabase();await StaffTrainingModel.createCollection();await StaffTrainingModel.createIndexes();await AuditLogModel.createCollection();
 const app=express();app.use(express.json());app.use(staffTrainingRouter);server=app.listen(0,'127.0.0.1');
 await new Promise<void>((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});baseUrl='http://127.0.0.1:'+server.address().port;
});
after(async()=>{if(server)await new Promise<void>((resolve,reject)=>server.close((err:Error|undefined)=>err?reject(err):resolve()));if(mongoose.connection.readyState===1){await mongoose.connection.db!.dropDatabase();await mongoose.disconnect();}});
test('real MongoDB: admins manage staff training; teachers are denied and invalid data is rejected',async()=>{
 const admin=await UserModel.create({record_id:'STAFF-TRAINING-ADMIN',email:'staff.training.admin@example.test',password_hash:'test-only',name:'Test Admin',role:'super_admin',status:'active'});
 const teacherUser=await UserModel.create({record_id:'STAFF-TRAINING-TEACHER-USER',email:'staff.training.teacher@example.test',password_hash:'test-only',name:'Test Teacher',role:'teacher',status:'active'});
 const inactiveAdmin=await UserModel.create({record_id:'STAFF-TRAINING-INACTIVE-ADMIN',email:'staff.training.inactive@example.test',password_hash:'test-only',name:'Inactive Admin',role:'super_admin',status:'inactive'});
 const profile=await TeacherModel.create({record_id:'STAFF-TRAINING-TEACHER',user_id:teacherUser.record_id,name:'Test Teacher',subject:'Science',status:'Active'});
 const adminToken=makeToken(admin.record_id!,'super_admin'),teacherToken=makeToken(teacherUser.record_id!,'teacher'),inactiveToken=makeToken(inactiveAdmin.record_id!,'super_admin');
 assert.equal((await request('/admin/staff-training',teacherToken)).status,403);
 assert.equal((await request('/admin/staff-training',inactiveToken)).status,403,'Inactive administrator accounts must be denied.');
 const invalid=await request('/admin/staff-training',adminToken,{method:'POST',body:{teacher_id:profile.record_id,title:'Workshop',start_date:'2026-02-30',end_date:'2026-03-01',hours:4}});
 assert.equal(invalid.status,400);
 assert.equal((await request('/admin/staff-training',adminToken,{method:'POST',body:{teacher_id:profile.record_id,title:'Workshop',start_date:'2026-11-01',end_date:'2026-11-02',hours:1.25}})).status,400,'Training hours must use half-hour increments.');
 const originalAuditCreate=(AuditLogModel as any).create;(AuditLogModel as any).create=async()=>{throw new Error('simulated training create audit failure');};
 try{const failed=await request('/admin/staff-training',adminToken,{method:'POST',body:{teacher_id:profile.record_id,title:'Audit Rollback Workshop',start_date:'2026-11-01',end_date:'2026-11-02',hours:2}});assert.equal(failed.status,500);}finally{(AuditLogModel as any).create=originalAuditCreate;}
 assert.equal(await StaffTrainingModel.countDocuments({title:'Audit Rollback Workshop'}),0,'Failed audit must roll back training creation.');
 const created=await request('/admin/staff-training',adminToken,{method:'POST',body:{teacher_id:profile.record_id,title:'Science Teaching Workshop',provider:'Training Centre',training_type:'Workshop',start_date:'2026-11-01',end_date:'2026-11-02',hours:6,notes:'Assessment strategies'}});
 assert.equal(created.status,201,JSON.stringify(created.body));assert.match(created.cacheControl,/no-store/i);
 const listed=await request('/admin/staff-training',adminToken);assert.equal(listed.status,200);assert.match(listed.cacheControl,/no-store/i);assert.equal(listed.body.trainings.length,1);
 (AuditLogModel as any).create=async()=>{throw new Error('simulated training status audit failure');};
 try{const failedStatus=await request('/admin/staff-training/'+created.body.training.training_id,adminToken,{method:'PATCH',body:{status:'In Progress'}});assert.equal(failedStatus.status,500);}finally{(AuditLogModel as any).create=originalAuditCreate;}
 assert.equal((await StaffTrainingModel.findOne({training_id:created.body.training.training_id}).lean())?.status,'Planned','Failed status audit must roll back status update.');
 const started=await request('/admin/staff-training/'+created.body.training.training_id,adminToken,{method:'PATCH',body:{status:'In Progress'}});
 assert.equal(started.status,200);assert.equal(started.body.training.status,'In Progress');
 const updated=await request('/admin/staff-training/'+created.body.training.training_id,adminToken,{method:'PATCH',body:{status:'Completed'}});
 assert.equal(updated.status,200);assert.equal(updated.body.training.status,'Completed');
 assert.equal((await request('/admin/staff-training/'+created.body.training.training_id,adminToken,{method:'PATCH',body:{status:'Planned'}})).status,409,'Completed training cannot be reopened.');
 (AuditLogModel as any).create=async()=>{throw new Error('simulated training delete audit failure');};
 try{const failedDelete=await request('/admin/staff-training/'+created.body.training.training_id,adminToken,{method:'DELETE'});assert.equal(failedDelete.status,500);}finally{(AuditLogModel as any).create=originalAuditCreate;}
 assert.ok(await StaffTrainingModel.findOne({training_id:created.body.training.training_id}).lean(),'Failed audit must roll back training deletion.');
 const deleted=await request('/admin/staff-training/'+created.body.training.training_id,adminToken,{method:'DELETE'});assert.equal(deleted.status,200);assert.match(deleted.cacheControl,/no-store/i);
 const empty=await request('/admin/staff-training',adminToken);assert.equal(empty.body.trainings.length,0);
});
