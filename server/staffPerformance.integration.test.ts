import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { staffPerformanceRouter } from './staffPerformanceRoutes.ts';
import { generateToken } from './auth.ts';
import { UserModel } from './models/User.ts';
import { TeacherModel } from './models/Teacher.ts';
import { StaffPerformanceReviewModel } from './models/StaffPerformanceReview.ts';
import { AuditLogModel } from './models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME = 'school_management_integration_test';
// MongoDB database names are limited to 63 characters. Keep this isolated name short.
const TEST_DATABASE_NAME = `staff_perf_${randomUUID().replaceAll('-', '')}`;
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
 const parsed=new URL(mongoUri); if(!['127.0.0.1','localhost'].includes(parsed.hostname)||parsed.pathname.substring(1)!==BASE_TEST_DATABASE_NAME)throw new Error('Refusing to run staff performance tests outside the isolated local integration database.');
 if(!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)throw new Error('A dedicated test JWT_SECRET is required.');
 parsed.pathname='/'+TEST_DATABASE_NAME;await mongoose.connect(parsed.toString());await StaffPerformanceReviewModel.createCollection();await StaffPerformanceReviewModel.createIndexes();await StaffPerformanceReviewModel.init();await AuditLogModel.createCollection();
 const app=express();app.use(express.json());app.use(staffPerformanceRouter);server=app.listen(0,'127.0.0.1');
 await new Promise<void>((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});baseUrl='http://127.0.0.1:'+server.address().port;
});
after(async()=>{if(server)await new Promise<void>((resolve,reject)=>server.close((err:Error|undefined)=>err?reject(err):resolve()));if(mongoose.connection.readyState===1){await mongoose.connection.db!.dropDatabase();await mongoose.disconnect();}});
test('real MongoDB: admin can create and list teacher reviews; teacher role is denied',async()=>{
 const admin=await UserModel.create({record_id:'STAFF-REVIEW-ADMIN',email:'staff.review.admin@example.test',password_hash:'test-only',name:'Test Admin',role:'super_admin',status:'active'});
 const teacher=await UserModel.create({record_id:'STAFF-REVIEW-TEACHER-USER',email:'staff.review.teacher@example.test',password_hash:'test-only',name:'Test Teacher',role:'teacher',status:'active'});
 const profile=await TeacherModel.create({record_id:'STAFF-REVIEW-TEACHER',user_id:teacher.record_id,name:'Test Teacher',subject:'Science',status:'Active'});
 const adminToken=makeToken(admin.record_id!,'super_admin'),teacherToken=makeToken(teacher.record_id!,'teacher');
 const denied=await request('/admin/staff-performance-reviews',teacherToken);assert.equal(denied.status,403);
 const bad=await request('/admin/staff-performance-reviews',adminToken,{method:'POST',body:{teacher_id:profile.record_id,review_period:'T1',ratings:{teaching_quality:8}}});assert.equal(bad.status,400);
 assert.equal((await request('/admin/staff-performance-reviews',adminToken,{method:'POST',body:{teacher_id:'UNKNOWN-TEACHER',review_period:'Term 1 2026',ratings:{teaching_quality:3,punctuality:3,classroom_management:3,student_engagement:3,professional_development:3}}})).status,404);
 const originalAuditCreate=(AuditLogModel as any).create;(AuditLogModel as any).create=async()=>{throw new Error('simulated staff review audit failure');};
 try{const failed=await request('/admin/staff-performance-reviews',adminToken,{method:'POST',body:{teacher_id:profile.record_id,review_period:'Audit Failure Period',ratings:{teaching_quality:5,punctuality:4,classroom_management:3,student_engagement:4,professional_development:5}}});assert.equal(failed.status,500);}finally{(AuditLogModel as any).create=originalAuditCreate;}
 assert.equal(await StaffPerformanceReviewModel.countDocuments({review_period:'Audit Failure Period'}),0,'Failed audit must roll back review creation.');
 const created=await request('/admin/staff-performance-reviews',adminToken,{method:'POST',body:{teacher_id:profile.record_id,review_period:'Term 1 2026',ratings:{teaching_quality:5,punctuality:4,classroom_management:3,student_engagement:4,professional_development:5},strengths:'Strong classroom practice.',confidential_note:'Private management note.'}});
 assert.equal(created.status,201,JSON.stringify(created.body));assert.match(created.cacheControl,/no-store/i);assert.equal(created.body.review.overall_score,4.2);
 const duplicate=await request('/admin/staff-performance-reviews',adminToken,{method:'POST',body:{teacher_id:profile.record_id,review_period:'Term 1 2026',ratings:{teaching_quality:4,punctuality:4,classroom_management:4,student_engagement:4,professional_development:4}}});assert.equal(duplicate.status,409,'A teacher must not receive duplicate appraisals for the same review period.');
 const listed=await request('/admin/staff-performance-reviews',adminToken);assert.equal(listed.status,200);assert.match(listed.cacheControl,/no-store/i);assert.equal(listed.body.reviews.length,1);assert.equal(listed.body.reviews[0].confidential_note,'Private management note.');
 (AuditLogModel as any).create=async()=>{throw new Error('simulated staff review delete audit failure');};
 try{const failedDelete=await request('/admin/staff-performance-reviews/'+created.body.review.review_id,adminToken,{method:'DELETE'});assert.equal(failedDelete.status,500);}finally{(AuditLogModel as any).create=originalAuditCreate;}
 assert.ok(await StaffPerformanceReviewModel.findOne({review_id:created.body.review.review_id}).lean(),'Failed audit must roll back review deletion.');
 const deleted=await request('/admin/staff-performance-reviews/'+created.body.review.review_id,adminToken,{method:'DELETE'});assert.equal(deleted.status,200);assert.match(deleted.cacheControl,/no-store/i);
 const empty=await request('/admin/staff-performance-reviews',adminToken);assert.equal(empty.body.reviews.length,0);
});
