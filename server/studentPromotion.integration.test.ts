import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import {studentPromotionRouter} from './studentPromotionRoutes.ts';
import {generateToken} from './auth.ts';
import {UserModel} from './models/User.ts';
import {StudentModel} from './models/Student.ts';
import {StudentPromotionModel} from './models/StudentPromotion.ts';
import {AuditLogModel} from './models/AuditLog.ts';
const BASE_TEST_DATABASE_NAME='school_management_integration_test',TEST_DATABASE_NAME=`school_mgmt_it_student_promotion_${process.pid}`,mongoUri=process.env.MONGODB_TEST_URI||'';
let server:any,baseUrl='';
const token=(id:string,role:'super_admin'|'teacher')=>generateToken({id,email:id+'@example.test',role,name:'Test Admin',linked_student_ids:[]});
async function request(path:string,auth:string,init:{method?:string;body?:unknown}={}){const r=await fetch(baseUrl+path,{method:init.method||'GET',headers:{Authorization:'Bearer '+auth,...(init.body===undefined?{}:{'Content-Type':'application/json'})},...(init.body===undefined?{}:{body:JSON.stringify(init.body)})});const raw=await r.text();let body:any=null;try{body=raw?JSON.parse(raw):null;}catch{body=raw;}return{status:r.status,body,cacheControl:r.headers.get('cache-control')||''};}
before(async()=>{if(!mongoUri)throw new Error('MONGODB_TEST_URI is required for the real MongoDB integration suite.');const u=new URL(mongoUri);if(!['127.0.0.1','localhost'].includes(u.hostname)||u.pathname.substring(1)!==BASE_TEST_DATABASE_NAME)throw new Error('Refusing to run student promotion tests outside the isolated local integration database.');if(!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)throw new Error('A dedicated test JWT_SECRET is required.');u.pathname='/'+TEST_DATABASE_NAME;await mongoose.connect(u.toString());await mongoose.connection.db!.dropDatabase();await StudentPromotionModel.createCollection();await StudentPromotionModel.createIndexes();await AuditLogModel.createCollection();const app=express();app.use(express.json());app.use(studentPromotionRouter);server=app.listen(0,'127.0.0.1');await new Promise<void>((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});baseUrl='http://127.0.0.1:'+server.address().port;});
after(async()=>{if(server)await new Promise<void>((resolve,reject)=>server.close((e:Error|undefined)=>e?reject(e):resolve()));if(mongoose.connection.readyState===1){await mongoose.connection.db!.dropDatabase();await mongoose.disconnect();}});
test('real MongoDB: admins plan and approve student promotion; teachers are denied and invalid years rejected',async()=>{
 const admin=await UserModel.create({record_id:'PROMOTION-ADMIN',email:'promotion.admin@example.test',password_hash:'test-only',name:'Test Admin',role:'super_admin',status:'active'});
 const teacher=await UserModel.create({record_id:'PROMOTION-TEACHER',email:'promotion.teacher@example.test',password_hash:'test-only',name:'Test Teacher',role:'teacher',status:'active'});
 const student=await StudentModel.create({record_id:'PROMOTION-STUDENT',admission_no:'PROM-001',roll_no:'12',full_name:'Test Student',father_name:'Test Parent',gender:'Male',class_name:'Class 5',section:'A',academic_status:'Active'});
 const adminToken=token(admin.record_id!,'super_admin'),teacherToken=token(teacher.record_id!,'teacher');
 assert.equal((await request('/admin/student-promotions',teacherToken)).status,403);
 const invalid=await request('/admin/student-promotions',adminToken,{method:'POST',body:{student_id:student.record_id,to_class:'Class 6',from_academic_year:'2025-2026',to_academic_year:'2027-2028'}});
 assert.equal(invalid.status,400);
 const originalAuditCreate=(AuditLogModel as any).create;(AuditLogModel as any).create=async()=>{throw new Error('simulated promotion create audit failure');};
 try{const failed=await request('/admin/student-promotions',adminToken,{method:'POST',body:{student_id:student.record_id,to_class:'Class 6',from_academic_year:'2025-2026',to_academic_year:'2026-2027'}});assert.equal(failed.status,500);}finally{(AuditLogModel as any).create=originalAuditCreate;}
 assert.equal(await StudentPromotionModel.countDocuments({student_id:student.record_id}),0,'Failed audit must roll back promotion plan creation.');
 const created=await request('/admin/student-promotions',adminToken,{method:'POST',body:{student_id:student.record_id,to_class:'Class 6',to_section:'B',from_academic_year:'2025-2026',to_academic_year:'2026-2027',notes:'Annual promotion'}});
 assert.equal(created.status,201,JSON.stringify(created.body));assert.match(created.cacheControl,/no-store/i);
 const listed=await request('/admin/student-promotions',adminToken);assert.equal(listed.body.promotions.length,1);assert.match(listed.cacheControl,/no-store/i);
 const duplicate=await request('/admin/student-promotions',adminToken,{method:'POST',body:{student_id:student.record_id,to_class:'Class 6',from_academic_year:'2025-2026',to_academic_year:'2026-2027'}});
 assert.equal(duplicate.status,409);
 (AuditLogModel as any).create=async()=>{throw new Error('simulated promotion review audit failure');};
 try{const failedReview=await request('/admin/student-promotions/'+created.body.promotion.promotion_id,adminToken,{method:'PATCH',body:{decision:'Promoted',notes:'Audit rollback'}});assert.equal(failedReview.status,500);}finally{(AuditLogModel as any).create=originalAuditCreate;}
 let refreshed=await StudentModel.findOne({record_id:student.record_id}).lean();
 assert.equal(refreshed?.class_name,'Class 5','Failed audit must roll back the roster change.');
 assert.equal((await StudentPromotionModel.findOne({promotion_id:created.body.promotion.promotion_id}).lean())?.decision,'Pending');
 await StudentModel.updateOne({record_id:student.record_id},{$set:{academic_status:'Inactive'}});
 assert.equal((await request('/admin/student-promotions/'+created.body.promotion.promotion_id,adminToken,{method:'PATCH',body:{decision:'Promoted'}})).status,409,'Inactive students cannot be promoted.');
 await StudentModel.updateOne({record_id:student.record_id},{$set:{academic_status:'Active'}});
 const approved=await request('/admin/student-promotions/'+created.body.promotion.promotion_id,adminToken,{method:'PATCH',body:{decision:'Promoted',notes:'Approved by administration'}});
 assert.equal(approved.status,200,JSON.stringify(approved.body));
 refreshed=await StudentModel.findOne({record_id:student.record_id}).lean();
 assert.equal(refreshed?.class_name,'Class 6');assert.equal(refreshed?.section,'B');
 assert.equal((await StudentPromotionModel.findOne({promotion_id:created.body.promotion.promotion_id}))?.decision,'Promoted');
 assert.equal((await request('/admin/student-promotions/'+created.body.promotion.promotion_id,adminToken,{method:'PATCH',body:{decision:'Retained'}})).status,409,'Final promotion decisions cannot be changed.');
 const originalAuditDelete=(AuditLogModel as any).create;(AuditLogModel as any).create=async()=>{throw new Error('simulated promotion delete audit failure');};
 try{assert.equal((await request('/admin/student-promotions/'+created.body.promotion.promotion_id,adminToken,{method:'DELETE'})).status,500);}finally{(AuditLogModel as any).create=originalAuditDelete;}
 assert.ok(await StudentPromotionModel.findOne({promotion_id:created.body.promotion.promotion_id}).lean(),'Failed audit must roll back promotion plan deletion.');
 assert.equal((await request('/admin/student-promotions/'+created.body.promotion.promotion_id,adminToken,{method:'DELETE'})).status,200);
});
