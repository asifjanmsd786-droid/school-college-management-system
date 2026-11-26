import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { schoolLostFoundRouter } from './schoolLostFoundRoutes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { SchoolLostFoundModel } from './models/SchoolLostFound.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
const TEST_DATABASE_NAME = `school_mgmt_it_lost_found_${process.pid}`;
const mongoUri = process.env.MONGODB_TEST_URI || '';
let server: any;
let baseUrl = '';
const makeToken = (id: string, role: 'super_admin'|'teacher') => generateToken({ id, email: id+'@example.test', role, name: role==='teacher'?'Test Teacher':'Test Admin', linked_student_ids: [] });
async function request(path: string, auth: string, init: { method?: string; body?: unknown } = {}) {
 const response = await fetch(baseUrl+path,{method:init.method||'GET',headers:{Authorization:'Bearer '+auth,...(init.body===undefined?{}:{'Content-Type':'application/json'})},...(init.body===undefined?{}:{body:JSON.stringify(init.body)})});
 const raw=await response.text();let body:any=null;try{body=raw?JSON.parse(raw):null;}catch{body=raw;}return {status:response.status,body,cacheControl:response.headers.get('cache-control')||''};
}
before(async()=>{
 if(!mongoUri)throw new Error('MONGODB_TEST_URI is required for the real MongoDB integration suite.');
 const parsed=new URL(mongoUri);if(!['127.0.0.1','localhost'].includes(parsed.hostname)||parsed.pathname.substring(1)!==BASE_TEST_DATABASE_NAME)throw new Error('Refusing to run lost and found tests outside the isolated local integration database.');
 if(!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)throw new Error('A dedicated test JWT_SECRET is required.');
 parsed.pathname='/'+TEST_DATABASE_NAME;await mongoose.connect(parsed.toString());await mongoose.connection.db!.dropDatabase();await SchoolLostFoundModel.createCollection();await SchoolLostFoundModel.init();await AuditLogModel.createCollection();
 const app=express();app.use(express.json());app.use(schoolLostFoundRouter);server=app.listen(0,'127.0.0.1');
 await new Promise<void>((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});baseUrl='http://127.0.0.1:'+server.address().port;
});
after(async()=>{if(server)await new Promise<void>((resolve,reject)=>server.close((err:Error|undefined)=>err?reject(err):resolve()));if(mongoose.connection.readyState===1)await mongoose.connection.db!.dropDatabase();await mongoose.disconnect();});
test('real MongoDB: admins manage lost and found; teachers are denied and invalid records are rejected',async()=>{
 const admin=await UserModel.create({record_id:'LOST-FOUND-ADMIN',email:'lost.found.admin@example.test',password_hash:'test-only',name:'Test Admin',role:'super_admin',status:'active'});
 const teacher=await UserModel.create({record_id:'LOST-FOUND-TEACHER',email:'lost.found.teacher@example.test',password_hash:'test-only',name:'Test Teacher',role:'teacher',status:'active'});
 const adminToken=makeToken(admin.record_id!,'super_admin'),teacherToken=makeToken(teacher.record_id!,'teacher');
 assert.equal((await request('/admin/lost-and-found',teacherToken)).status,403);
 const invalid=await request('/admin/lost-and-found',adminToken,{method:'POST',body:{item_name:'Keys',location_found:'Library',date_found:'2026-02-30'}});
 assert.equal(invalid.status,400);
 assert.equal((await request('/admin/lost-and-found',adminToken,{method:'POST',body:{item_name:'Future item',location_found:'Library',date_found:'2099-01-01'}})).status,400);
 assert.equal((await request('/admin/lost-and-found',adminToken,{method:'POST',body:{item_name:'Invalid category',location_found:'Library',date_found:'2026-11-18',category:'Weapons'}})).status,400);
 const originalAuditCreate=(AuditLogModel as any).create;(AuditLogModel as any).create=async()=>{throw new Error('simulated lost found create audit failure');};
 try{const failed=await request('/admin/lost-and-found',adminToken,{method:'POST',body:{item_name:'Rollback item',location_found:'Library',date_found:'2026-11-18'}});assert.equal(failed.status,500);}finally{(AuditLogModel as any).create=originalAuditCreate;}
 assert.equal(await SchoolLostFoundModel.countDocuments({item_name:'Rollback item'}),0,'Failed audit must roll back lost and found creation.');
 const created=await request('/admin/lost-and-found',adminToken,{method:'POST',body:{item_name:'Blue water bottle',location_found:'Library',date_found:'2026-11-18',category:'Other'}});
 assert.equal(created.status,201,JSON.stringify(created.body));assert.match(created.cacheControl,/no-store/i);
 const listed=await request('/admin/lost-and-found',adminToken);assert.equal(listed.status,200);assert.match(listed.cacheControl,/no-store/i);assert.equal(listed.body.items.length,1);
 const id=created.body.item.item_id;
 assert.equal((await request('/admin/lost-and-found/'+id,adminToken,{method:'PATCH',body:{status:'Claimed'}})).status,400,'Claimant name is required.');
 assert.equal((await request('/admin/lost-and-found/'+id,adminToken,{method:'PATCH',body:{status:'Claimed',claimed_by:'Test Guardian',claim_contact:'bad-contact'}})).status,400,'Invalid claim contact must be rejected.');
 (AuditLogModel as any).create=async()=>{throw new Error('simulated lost found status audit failure');};
 try{const failed=await request('/admin/lost-and-found/'+id,adminToken,{method:'PATCH',body:{status:'Claimed',claimed_by:'Test Guardian'} });assert.equal(failed.status,500);}finally{(AuditLogModel as any).create=originalAuditCreate;}
 assert.equal((await SchoolLostFoundModel.findOne({item_id:id}).lean())?.status,'Found','Failed audit must roll back claim status.');
 const updated=await request('/admin/lost-and-found/'+id,adminToken,{method:'PATCH',body:{status:'Claimed',claimed_by:'Test Guardian',claim_contact:'03001234567'}});
 assert.equal(updated.status,200);assert.equal(updated.body.item.status,'Claimed');
 const reverted=await request('/admin/lost-and-found/'+id,adminToken,{method:'PATCH',body:{status:'Found'}});
 assert.equal(reverted.status,200);assert.equal(reverted.body.item.claimed_by,'');assert.equal(reverted.body.item.claim_contact,'');
 const disposed=await request('/admin/lost-and-found/'+id,adminToken,{method:'PATCH',body:{status:'Disposed'}});
 assert.equal(disposed.status,200);
 assert.equal((await request('/admin/lost-and-found/'+id,adminToken,{method:'PATCH',body:{status:'Found'}})).status,409,'Disposed items cannot be reopened.');
 (AuditLogModel as any).create=async()=>{throw new Error('simulated lost found delete audit failure');};
 try{const failed=await request('/admin/lost-and-found/'+id,adminToken,{method:'DELETE'});assert.equal(failed.status,500);}finally{(AuditLogModel as any).create=originalAuditCreate;}
 assert.ok(await SchoolLostFoundModel.findOne({item_id:id}).lean(),'Failed audit must roll back lost and found deletion.');
 const deleted=await request('/admin/lost-and-found/'+id,adminToken,{method:'DELETE'});assert.equal(deleted.status,200);assert.match(deleted.cacheControl,/no-store/i);
 assert.equal(await SchoolLostFoundModel.countDocuments({}),0);
});
