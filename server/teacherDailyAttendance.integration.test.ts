import test,{before,after}from'node:test';
import assert from'node:assert/strict';
import express from'express';
import mongoose from'mongoose';
import{teacherDailyAttendanceRouter}from'./teacherDailyAttendanceRoutes.ts';
import{generateToken}from'./auth.ts';
import{UserModel}from'./models/User.ts';
import{TeacherModel}from'./models/Teacher.ts';
import{TeacherDailyAttendanceModel}from'./models/TeacherDailyAttendance.ts';
const DB='school_management_integration_test',NAME='school_mgmt_it_teacher_daily_'+process.pid,uri=process.env.MONGODB_TEST_URI||'';
let server:any,base='';
const token=(id:string,role:'teacher'|'super_admin')=>generateToken({id,email:id+'@test.local',role,name:'Test '+role,linked_student_ids:[]});
async function call(path:string,auth:string,method='GET'){const r=await fetch(base+path,{method,headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json'},...(method==='POST'?{body:JSON.stringify({note:'integration test'})}:{})});return{status:r.status,body:await r.json()};}
before(async()=>{if(!uri)throw new Error('MONGODB_TEST_URI required');const u=new URL(uri);if(!['localhost','127.0.0.1'].includes(u.hostname)||u.pathname.slice(1)!==DB)throw new Error('Refusing non-isolated MongoDB URI');if(!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)throw new Error('Dedicated test JWT_SECRET required');await mongoose.connect(uri,{dbName:NAME});await Promise.all([UserModel.createIndexes(),TeacherModel.createIndexes(),TeacherDailyAttendanceModel.createIndexes()]);const app=express();app.use(express.json());app.use(teacherDailyAttendanceRouter);server=app.listen(0);await new Promise<void>(resolve=>server.once('listening',resolve));base='http://127.0.0.1:'+server.address().port;});
after(async()=>{if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));if(mongoose.connection.readyState===1){await mongoose.connection.dropDatabase();await mongoose.disconnect();}});
test('teacher check-in is self-scoped, duplicate-safe and checkout is one-time',async()=>{const id='teacher_'+process.pid;await UserModel.create({record_id:id,email:id+'@test.local',password_hash:'test-only',name:'Test Teacher',role:'teacher',status:'active'});await TeacherModel.create({record_id:'profile_'+id,user_id:id,name:'Test Teacher',subject:'Science',classes:['8'],contact_no:'',joining_date:'2026-01-01',experience:'',status:'Active',bio:''});const auth=token(id,'teacher');const first=await call('/teacher/daily-attendance/check-in',auth,'POST');assert.equal(first.status,201);const duplicate=await call('/teacher/daily-attendance/check-in',auth,'POST');assert.equal(duplicate.status,409);const checkout=await call('/teacher/daily-attendance/check-out',auth,'POST');assert.equal(checkout.status,200);const second=await call('/teacher/daily-attendance/check-out',auth,'POST');assert.equal(second.status,409);});
test('admin token cannot use teacher self-service route',async()=>{const id='admin_'+process.pid;await UserModel.create({record_id:id,email:id+'@test.local',password_hash:'test-only',name:'Test Admin',role:'super_admin',status:'active'});const result=await call('/teacher/daily-attendance',token(id,'super_admin'));assert.equal(result.status,403);});
