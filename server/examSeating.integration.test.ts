import test,{before,after}from'node:test';
import assert from'node:assert/strict';
import express from'express';
import mongoose from'mongoose';
import{examSeatingRouter}from'./examSeatingRoutes.ts';
import{generateToken}from'./auth.ts';
import{UserModel}from'./models/User.ts';
import{ExamModel}from'./models/Exam.ts';
import{StudentModel}from'./models/Student.ts';
import{ExamSeatingPlanModel}from'./models/ExamSeatingPlan.ts';
import{AuditLogModel}from'./models/AuditLog.ts';
const BASE_DB='school_management_integration_test',DB=`school_mgmt_it_exam_seating_${process.pid}`,uri=process.env.MONGODB_TEST_URI||'';
let server:any,base='';
const token=(id:string,role:'super_admin'|'teacher')=>generateToken({id,email:id+'@example.test',role,name:'Test',linked_student_ids:[]});
async function call(path:string,t:string,method='GET',body?:unknown){
 const r=await fetch(base+path,{method,headers:{Authorization:'Bearer '+t,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const raw=await r.text();let data:any;try{data=JSON.parse(raw)}catch{data=raw}
 return{status:r.status,body:data,cacheControl:r.headers.get('cache-control')||''};
}
before(async()=>{
 if(!uri)throw new Error('MONGODB_TEST_URI required');
 const u=new URL(uri);if(!['127.0.0.1','localhost'].includes(u.hostname)||u.pathname.slice(1)!==BASE_DB)throw new Error('Refusing non-local integration database');
 if(!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)throw new Error('Dedicated test JWT_SECRET required');
 u.pathname='/'+DB;await mongoose.connect(u.toString());await mongoose.connection.db!.dropDatabase();
 await ExamSeatingPlanModel.createCollection();await ExamSeatingPlanModel.createIndexes();await AuditLogModel.createCollection();
 const app=express();app.use(express.json());app.use(examSeatingRouter);
 server=app.listen(0,'127.0.0.1');await new Promise<void>((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
 base='http://127.0.0.1:'+server.address().port;
});
after(async()=>{
 if(server)await new Promise<void>((resolve,reject)=>server.close((err:Error|undefined)=>err?reject(err):resolve()));
 if(mongoose.connection.readyState===1){await mongoose.connection.db!.dropDatabase();await mongoose.disconnect();}
});
test('MongoDB seating planner enforces roles, canonical students, capacity and room conflicts atomically',async()=>{
 const admin=await UserModel.create({record_id:'SEAT-ADMIN',email:'seat.admin@example.test',password_hash:'test',name:'Admin',role:'super_admin',status:'active'});
 const teacher=await UserModel.create({record_id:'SEAT-TEACHER',email:'seat.teacher@example.test',password_hash:'test',name:'Teacher',role:'teacher',status:'active'});
 const a=token(admin.record_id!,'super_admin'),t=token(teacher.record_id!,'teacher');
 await ExamModel.create({record_id:'EXAM-SEAT-1',title:'Annual Test',term:'Annual',academic_year:'2026-2027',start_date:'2026-11-18',end_date:'2026-11-20',classes:['Class 8'],status:'Scheduled'});
 const seeded=await StudentModel.create([
  {record_id:'SEAT-STU-1',admission_no:'SEAT-A1',roll_no:'01',full_name:'Test One',father_name:'Test',gender:'Male',class_name:'Class 8',section:'A',academic_status:'Active'},
  {record_id:'SEAT-STU-2',admission_no:'SEAT-A2',roll_no:'02',full_name:'Test Two',father_name:'Test',gender:'Female',class_name:'Class 8',section:'A',academic_status:'Active'},
  {record_id:'SEAT-STU-3',admission_no:'SEAT-B1',roll_no:'03',full_name:'Test Three',father_name:'Test',gender:'Male',class_name:'Class 8',section:'B',academic_status:'Active'},
 ]);
 assert.equal((await call('/admin/exam-seating',t)).status,403);
 const payload={exam_id:'EXAM-SEAT-1',exam_date:'2026-11-18',session:'Morning',class_name:'Class 8',section:'A',room:'Hall A',capacity:1,student_ids:['SEAT-STU-1','SEAT-STU-2']};
 assert.equal((await call('/admin/exam-seating',a,'POST',payload)).status,400,'Capacity must cover every selected student.');
 assert.equal((await call('/admin/exam-seating',a,'POST',{...payload,exam_date:'2026-02-31',capacity:2})).status,400,'Invalid calendar dates must be rejected.');
 const duplicateIds=await call('/admin/exam-seating',a,'POST',{...payload,capacity:2,student_ids:['SEAT-STU-1','SEAT-STU-1']});
 assert.equal(duplicateIds.status,400);assert.match(duplicateIds.body.error,/duplicate/i);
 const originalAuditCreate=(AuditLogModel as any).create;(AuditLogModel as any).create=async()=>{throw new Error('simulated seating create audit failure');};
 try{assert.equal((await call('/admin/exam-seating',a,'POST',{...payload,capacity:2})).status,500);}finally{(AuditLogModel as any).create=originalAuditCreate;}
 assert.equal(await ExamSeatingPlanModel.countDocuments({}),0,'Failed audit must roll back seating plan creation.');
 const made=await call('/admin/exam-seating',a,'POST',{...payload,capacity:2,student_ids:[String(seeded[0]._id),String(seeded[1]._id)]});
 assert.equal(made.status,201,JSON.stringify(made.body));assert.match(made.cacheControl,/no-store/i);
 assert.equal(made.body.plan.seats.length,2);
 assert.equal(made.body.plan.seats[0].student_id,'SEAT-STU-1','Mongo _id inputs must be stored as canonical student IDs.');
 const examAliasConflict=await call('/admin/exam-seating',a,'POST',{...payload,exam_id:String((await ExamModel.findOne({record_id:'EXAM-SEAT-1'}).lean())?._id),capacity:2,room:'Hall C',student_ids:['SEAT-STU-1']});
 assert.equal(examAliasConflict.status,409,'Record ID and Mongo _id aliases must resolve to the same canonical exam identity.');
 await ExamModel.create({record_id:'EXAM-SEAT-2',title:'Supplementary Test',term:'Supplementary',academic_year:'2026-2027',start_date:'2026-11-18',end_date:'2026-11-20',classes:['Class 8'],status:'Scheduled'});
 const crossExamConflict=await call('/admin/exam-seating',a,'POST',{...payload,exam_id:'EXAM-SEAT-2',capacity:2,room:'Hall B',student_ids:['SEAT-STU-1']});
 assert.equal(crossExamConflict.status,409);assert.match(crossExamConflict.body.error,/already has a seat/i);
 const roomConflict=await call('/admin/exam-seating',a,'POST',{...payload,section:'B',capacity:2,room:'hall a',student_ids:['SEAT-STU-3']});
 assert.equal(roomConflict.status,409,'Room allocation must be case-insensitive.');
 const list=await call('/admin/exam-seating',a);assert.equal(list.body.plans.length,1);assert.match(list.cacheControl,/no-store/i);
 const originalAuditDelete=(AuditLogModel as any).create;(AuditLogModel as any).create=async()=>{throw new Error('simulated seating delete audit failure');};
 try{assert.equal((await call('/admin/exam-seating/'+made.body.plan.plan_id,a,'DELETE')).status,500);}finally{(AuditLogModel as any).create=originalAuditDelete;}
 assert.ok(await ExamSeatingPlanModel.findOne({plan_id:made.body.plan.plan_id}).lean(),'Failed audit must roll back seating plan deletion.');
 const deleted=await call('/admin/exam-seating/'+made.body.plan.plan_id,a,'DELETE');assert.equal(deleted.status,200);assert.match(deleted.cacheControl,/no-store/i);
 assert.equal(await ExamSeatingPlanModel.countDocuments({}),0);
});
