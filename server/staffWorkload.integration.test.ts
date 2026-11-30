import test,{before,after}from'node:test';
import assert from'node:assert/strict';
import express from'express';
import mongoose from'mongoose';
import{staffWorkloadRouter}from'./staffWorkloadRoutes.ts';
import{generateToken}from'./auth.ts';
import{UserModel}from'./models/User.ts';
import{TeacherModel}from'./models/Teacher.ts';
import{TimetableModel}from'./models/Timetable.ts';
import{TeacherLeaveRequestModel}from'./models/TeacherLeaveRequest.ts';
import{StaffTrainingModel}from'./models/StaffTraining.ts';
import{StaffPerformanceReviewModel}from'./models/StaffPerformanceReview.ts';

const BASE_TEST_DATABASE_NAME='school_management_integration_test';
const TEST_DATABASE_NAME=`school_mgmt_it_staff_workload_${process.pid}`;
const mongoUri=process.env.MONGODB_TEST_URI||'';
let server:any,baseUrl='';
const token=(id:string,role:'super_admin'|'teacher')=>generateToken({id,email:id+'@example.test',role,name:role==='teacher'?'Test Teacher':'Test Admin',linked_student_ids:[]});
async function request(path:string,auth:string){const response=await fetch(baseUrl+path,{headers:{Authorization:'Bearer '+auth}});const raw=await response.text();let body:any=null;try{body=raw?JSON.parse(raw):null;}catch{body=raw;}return{status:response.status,body,cacheControl:response.headers.get('cache-control')||''};}
before(async()=>{
 if(!mongoUri)throw new Error('MONGODB_TEST_URI is required for the real MongoDB integration suite.');
 const parsed=new URL(mongoUri);if(!['127.0.0.1','localhost'].includes(parsed.hostname)||parsed.pathname.substring(1)!==BASE_TEST_DATABASE_NAME)throw new Error('Refusing to run staff workload tests outside the isolated local integration database.');
 if(!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)throw new Error('A dedicated test JWT_SECRET is required.');
 parsed.pathname='/'+TEST_DATABASE_NAME;await mongoose.connect(parsed.toString());await mongoose.connection.db!.dropDatabase();
 for(const model of [TeacherModel,TimetableModel,TeacherLeaveRequestModel,StaffTrainingModel,StaffPerformanceReviewModel]){await model.createCollection();await model.createIndexes();}
 await UserModel.createCollection();
 const app=express();app.use(express.json());app.use(staffWorkloadRouter);server=app.listen(0,'127.0.0.1');await new Promise<void>((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});baseUrl='http://127.0.0.1:'+server.address().port;
});
after(async()=>{if(server)await new Promise<void>((resolve,reject)=>server.close((err:Error|undefined)=>err?reject(err):resolve()));if(mongoose.connection.readyState===1){await mongoose.connection.db!.dropDatabase();await mongoose.disconnect();}});
test('real MongoDB: admin sees aggregated teacher workload while teacher role is denied',async()=>{
 const admin=await UserModel.create({record_id:'STAFF-WORKLOAD-ADMIN',email:'staff.workload.admin@example.test',password_hash:'test-only',name:'Test Admin',role:'super_admin',status:'active'});
 const teacherUser=await UserModel.create({record_id:'STAFF-WORKLOAD-TEACHER-USER',email:'staff.workload.teacher@example.test',password_hash:'test-only',name:'Test Teacher',role:'teacher',status:'active'});
 const profile=await TeacherModel.create({record_id:'STAFF-WORKLOAD-TEACHER',user_id:teacherUser.record_id,name:'Test Teacher',subject:'Science',classes:['Class 8'],status:'Active'});
 const inactive=await TeacherModel.create({record_id:'STAFF-WORKLOAD-INACTIVE',name:'Inactive Teacher',subject:'Math',status:'Resigned'});
 await TimetableModel.create([{record_id:'TW-WORK-1',class_name:'Class 8',section:'A',subject:'Science',teacher_name:'Test Teacher',day:'Monday',start_time:'08:00 AM',end_time:'08:45 AM',room:'R1'},{record_id:'TW-WORK-2',class_name:'Class 8',section:'A',subject:'Science',teacher_name:'Test Teacher',day:'Tuesday',start_time:'09:00 AM',end_time:'10:00 AM',room:'R1'},{record_id:'TW-WORK-3',class_name:'Class 8',section:'A',subject:'Science',teacher_name:'Test Teacher',day:'Wednesday',start_time:'12:15',end_time:'01:00',room:'R1'},{record_id:'TW-WORK-4',class_name:'Class 8',section:'A',subject:'Science',teacher_name:'Test Teacher',day:'Thursday',start_time:'01:00',end_time:'01:45',room:'R1'}]);
 await TeacherLeaveRequestModel.create([{request_id:'LEAVE-WORK-1',teacher_id:profile.record_id,teacher_name:'Test Teacher',teacher_user_id:teacherUser.record_id,leave_type:'Sick',from_date:'2026-11-10',to_date:'2026-11-11',total_days:2,day_keys:['2026-11-10','2026-11-11'],reason:'Medical appointment',status:'Approved'},{request_id:'LEAVE-WORK-2',teacher_id:profile.record_id,teacher_name:'Test Teacher',teacher_user_id:teacherUser.record_id,leave_type:'Casual',from_date:'2026-11-20',to_date:'2026-11-20',total_days:1,day_keys:['2026-11-20'],reason:'Family matter',status:'Pending'}]);
 await StaffTrainingModel.create([{training_id:'TRAIN-WORK-1',teacher_id:profile.record_id,teacher_name:'Test Teacher',title:'Science Workshop',provider:'Test Provider',training_type:'Workshop',start_date:'2026-11-01',end_date:'2026-11-02',hours:6,status:'Completed',created_by_user_id:admin.record_id,created_by_name:admin.name}]);
 await StaffPerformanceReviewModel.create([{review_id:'REVIEW-WORK-1',teacher_id:profile.record_id,teacher_name:'Test Teacher',subject:'Science',review_period:'Term 1 2026',ratings:{teaching_quality:4,punctuality:4,classroom_management:4,student_engagement:4,professional_development:4},overall_score:4,reviewed_by_user_id:admin.record_id,reviewed_by_name:admin.name}]);
 await TeacherModel.create({record_id:'STAFF-SHARED-A',name:'Shared Name',subject:'Math',classes:['7'],status:'Active'});
 await TeacherModel.create({record_id:'STAFF-SHARED-B',name:'Shared Name',subject:'Math',classes:['8'],status:'Active'});
 await TimetableModel.create({record_id:'TW-SHARED-1',class_name:'Class 7',section:'A',subject:'Math',teacher_name:'Shared Name',day:'Wednesday',start_time:'10:00 AM',end_time:'11:00 AM',room:'R2'});
 const adminToken=token(admin.record_id!,'super_admin'),teacherToken=token(teacherUser.record_id!,'teacher');
 const denied=await request('/admin/staff-workload-analytics',teacherToken);assert.equal(denied.status,403);
 const result=await request('/admin/staff-workload-analytics?start_date=2026-11-01&end_date=2026-11-30',adminToken);
 assert.equal(result.status,200,JSON.stringify(result.body));assert.match(result.cacheControl,/no-store/i);
 assert.equal(result.body.summary.active_staff,1);assert.equal(result.body.summary.total_weekly_timetable_hours,3.25,'Afternoon shorthand periods must be included in weekly workload hours.');
 assert.equal(result.body.summary.approved_leave_days,2);assert.equal(result.body.summary.pending_leave_requests,1);
 assert.equal(result.body.summary.completed_training_hours,6);assert.equal(result.body.summary.average_latest_performance_score,4);
 const primary=result.body.rows.find((row:any)=>row.teacher_id===profile.record_id);assert.equal(primary.latest_performance_score,4);
 const sharedRows=result.body.rows.filter((row:any)=>row.teacher_name==='Shared Name');assert.equal(sharedRows.length,2);assert.ok(sharedRows.every((row:any)=>row.weekly_timetable_sessions===0&&row.weekly_timetable_hours===0));
 assert.equal(result.body.summary.ambiguous_timetable_teacher_names,1);assert.equal(result.body.data_notes.teacher_daily_attendance,'not_tracked');
 const invalid=await request('/admin/staff-workload-analytics?start_date=2026-12-01&end_date=2026-11-01',adminToken);assert.equal(invalid.status,400);
});
