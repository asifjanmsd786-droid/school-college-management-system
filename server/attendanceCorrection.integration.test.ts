import test,{before,after}from'node:test';
import assert from'node:assert/strict';
import express from'express';
import mongoose from'mongoose';
import{router}from'./routes.ts';
import{generateToken}from'./auth.ts';
import{UserModel}from'./models/User.ts';
import{StudentModel}from'./models/Student.ts';
import{AttendanceModel}from'./models/Attendance.ts';
import{AttendanceCorrectionRequestModel}from'./models/AttendanceCorrectionRequest.ts';
import{AuditLogModel}from'./models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME='school_management_integration_test';
const TEST_DATABASE_NAME='school_mgmt_it_attendance_corrections_'+process.pid;
const mongoUri=process.env.MONGODB_TEST_URI||'';
let server:any,baseUrl='';
const token=(id:string,email:string,role:'student'|'parent'|'admin'|'teacher',name:string,linkedId?:string,linkedStudentIds:string[]=[])=>
 generateToken({id,email,role,name,linked_id:linkedId,linked_student_ids:linkedStudentIds});
async function request(path:string,auth:string,init:{method?:string;body?:unknown}={}){
 const response=await fetch(baseUrl+path,{method:init.method||'GET',headers:{Authorization:'Bearer '+auth,...(init.body===undefined?{}:{'Content-Type':'application/json'})},...(init.body===undefined?{}:{body:JSON.stringify(init.body)})});
 const raw=await response.text();let body:any=null;try{body=raw?JSON.parse(raw):null;}catch{body=raw;}
 return{status:response.status,body,cacheControl:response.headers.get('cache-control')||''};
}
function schoolDate(offsetDays:number){
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
 const values=Object.fromEntries(parts.map(p=>[p.type,p.value]));
 const date=new Date(values.year+'-'+values.month+'-'+values.day+'T00:00:00Z');
 date.setUTCDate(date.getUTCDate()+offsetDays);
 return date.toISOString().slice(0,10);
}

before(async()=>{
 if(!mongoUri)throw new Error('MONGODB_TEST_URI is required for attendance correction integration tests.');
 const parsed=new URL(mongoUri);
 if(!['127.0.0.1','localhost'].includes(parsed.hostname)||parsed.pathname.replace(/^\//,'')!==BASE_TEST_DATABASE_NAME)throw new Error('Attendance correction tests may only use localhost and the isolated integration-test database.');
 if(!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)throw new Error('A dedicated test JWT_SECRET is required.');
 parsed.pathname='/'+TEST_DATABASE_NAME;
 await mongoose.connect(parsed.toString());
 await mongoose.connection.db!.dropDatabase();
 await Promise.all([UserModel.init(),StudentModel.init(),AttendanceModel.init(),AttendanceCorrectionRequestModel.init(),AuditLogModel.init()]);
 await AttendanceCorrectionRequestModel.createIndexes();
 const app=express();app.use(express.json());app.use(router);
 server=app.listen(0,'127.0.0.1');
 await new Promise<void>((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
 baseUrl='http://127.0.0.1:'+server.address().port;
});

after(async()=>{
 if(server)await new Promise<void>((resolve,reject)=>server.close((err:Error|undefined)=>err?reject(err):resolve()));
 if(mongoose.connection.readyState===1){await mongoose.connection.db!.dropDatabase();await mongoose.disconnect();}
});

test('attendance correction requests enforce live ownership, current-state revalidation and atomic approval',async()=>{
 const studentA=await UserModel.create({record_id:'ATT-CORR-STUDENT-USER-A',email:'att-corr-student-a@example.test',password_hash:'integration-only',name:'Attendance Student A',role:'student',status:'active',linked_id:'ATT-CORR-STUDENT-A'});
 const studentB=await UserModel.create({record_id:'ATT-CORR-STUDENT-USER-B',email:'att-corr-student-b@example.test',password_hash:'integration-only',name:'Attendance Student B',role:'student',status:'active',linked_id:'ATT-CORR-STUDENT-B'});
 const parent=await UserModel.create({record_id:'ATT-CORR-PARENT',email:'att-corr-parent@example.test',password_hash:'integration-only',name:'Attendance Parent',role:'parent',status:'active',linked_id:'ATT-CORR-STUDENT-A',linked_student_ids:['ATT-CORR-STUDENT-A','ATT-CORR-ADM-LEGACY']});
 const outsider=await UserModel.create({record_id:'ATT-CORR-OUTSIDER',email:'att-corr-outsider@example.test',password_hash:'integration-only',name:'Outsider Parent',role:'parent',status:'active',linked_id:'ATT-CORR-STUDENT-B',linked_student_ids:['ATT-CORR-STUDENT-B']});
 const admin=await UserModel.create({record_id:'ATT-CORR-ADMIN',email:'att-corr-admin@example.test',password_hash:'integration-only',name:'Attendance Admin',role:'admin',status:'active'});
 const inactiveAdmin=await UserModel.create({record_id:'ATT-CORR-INACTIVE-ADMIN',email:'att-corr-inactive-admin@example.test',password_hash:'integration-only',name:'Inactive Attendance Admin',role:'admin',status:'inactive'});
 await StudentModel.create([
  {record_id:'ATT-CORR-STUDENT-A',user_id:studentA.record_id,admission_no:'ATT-CORR-ADM-A',roll_no:'AC-01',full_name:'Attendance Student A',father_name:'Parent A',gender:'Male',class_name:'Class 8',section:'A',parent_user_id:parent.record_id,academic_status:'Active'},
  {record_id:'ATT-CORR-STUDENT-B',user_id:studentB.record_id,admission_no:'ATT-CORR-ADM-B',roll_no:'AC-02',full_name:'Attendance Student B',father_name:'Parent B',gender:'Female',class_name:'Class 7',section:'B',academic_status:'Active'},
  {record_id:'ATT-CORR-STUDENT-LEGACY',admission_no:'ATT-CORR-ADM-LEGACY',roll_no:'AC-03',full_name:'Legacy Attendance Student',father_name:'Parent A',gender:'Male',class_name:'Class 6',section:'A',parent_user_id:parent.record_id,academic_status:'Active'},
 ]);
 const d1=schoolDate(-2),d2=schoolDate(-3),d3=schoolDate(-4);
 await AttendanceModel.create([
  {record_id:'ATT-CORR-ATTENDANCE-A1',student_id:'ATT-CORR-STUDENT-A',student_name:'Attendance Student A',class_name:'Class 8',section:'A',date:d1,status:'Absent',marked_by:'Teacher'},
  {record_id:'ATT-CORR-ATTENDANCE-A2',student_id:'ATT-CORR-STUDENT-A',student_name:'Attendance Student A',class_name:'Class 8',section:'A',date:d2,status:'Absent',marked_by:'Teacher'},
 ]);
 const studentToken=token(studentA.record_id!,studentA.email,'student',studentA.name,'ATT-CORR-STUDENT-A');
 const otherStudentToken=token(studentB.record_id!,studentB.email,'student',studentB.name,'ATT-CORR-STUDENT-B');
 const parentToken=token(parent.record_id!,parent.email,'parent',parent.name,'ATT-CORR-STUDENT-B',['ATT-CORR-STUDENT-B']);
 const outsiderToken=token(outsider.record_id!,outsider.email,'parent',outsider.name,'ATT-CORR-STUDENT-B',['ATT-CORR-STUDENT-B']);
 const adminToken=token(admin.record_id!,admin.email,'admin',admin.name);
 const inactiveAdminToken=token(inactiveAdmin.record_id!,inactiveAdmin.email,'admin',inactiveAdmin.name);
 const teacherToken=token('ATT-CORR-TEACHER','att-corr-teacher@example.test','teacher','Attendance Teacher');
 const payload={student_id:'ATT-CORR-STUDENT-A',date:d1,requested_status:'Present',reason:'I was present in class but was mistakenly marked absent.'};

 assert.equal((await request('/student/attendance-corrections',teacherToken)).status,403);
 assert.equal((await request('/student/attendance-corrections',outsiderToken,{method:'POST',body:payload})).status,403);
 assert.equal((await request('/student/attendance-corrections',studentToken,{method:'POST',body:{...payload,student_id:'ATT-CORR-STUDENT-B'}})).status,403);
 assert.equal((await request('/admin/attendance-corrections',inactiveAdminToken)).status,403);
 assert.equal((await request('/admin/attendance-corrections',teacherToken)).status,403);

 const created=await request('/student/attendance-corrections',studentToken,{method:'POST',body:payload});
 assert.equal(created.status,201,JSON.stringify(created.body));
 const requestId=created.body.request.request_id;
 assert.equal(created.body.request.current_status,'Absent');
 assert.equal(created.body.request.status,'Pending');
 assert.equal((await request('/student/attendance-corrections',parentToken,{method:'POST',body:payload})).status,409,'A duplicate pending request for the same student/date must be rejected.');
 assert.equal((await request('/student/attendance-corrections/'+requestId+'/cancel',parentToken,{method:'PATCH'})).status,404,'A parent cannot cancel a request submitted by the student.');
 const studentHistory=await request('/student/attendance-corrections?page=1&page_size=1',studentToken);
 assert.equal(studentHistory.status,200);assert.equal(studentHistory.body.pagination.total,1);assert.equal(studentHistory.body.requests[0].request_id,requestId);
 const parentHistory=await request('/student/attendance-corrections?page=1&page_size=1',parentToken);
 assert.equal(parentHistory.status,200);assert.equal(parentHistory.body.pagination.total,1);assert.equal(parentHistory.body.requests[0].request_id,requestId);
 assert.match(parentHistory.cacheControl,/no-store/i);
 assert.equal((await request('/student/attendance-corrections?page=0',studentToken)).status,400);
 assert.equal((await request('/student/attendance-corrections?page_size=101',studentToken)).status,400);
 assert.equal((await request('/student/attendance-corrections',studentToken,{method:'POST',body:{...payload,date:schoolDate(-15)}})).status,400);
 assert.equal((await request('/student/attendance-corrections',studentToken,{method:'POST',body:{...payload,date:schoolDate(1)}})).status,400);
 assert.equal((await request('/student/attendance-corrections',studentToken,{method:'POST',body:{...payload,requested_status:'Absent'}})).status,400);
 assert.equal((await request('/student/attendance-corrections',studentToken,{method:'POST',body:{...payload,reason:'short'}})).status,400);

 const legacyRequest=await request('/student/attendance-corrections',parentToken,{method:'POST',body:{student_id:'ATT-CORR-ADM-LEGACY',date:d3,requested_status:'Leave',reason:'Student was on approved medical leave on this date.'}});
 assert.equal(legacyRequest.status,201,'Live parent links should resolve legacy children by admission number.');
 const cancelOwn=await request('/student/attendance-corrections/'+requestId+'/cancel',studentToken,{method:'PATCH'});
 assert.equal(cancelOwn.status,200);assert.equal(cancelOwn.body.request.status,'Withdrawn');
 const reapply=await request('/student/attendance-corrections',studentToken,{method:'POST',body:payload});
 assert.equal(reapply.status,201,'Withdrawing a pending request releases the student/date slot.');

 const adminQueue=await request('/admin/attendance-corrections?status=All&page=1&page_size=1',adminToken);
 assert.equal(adminQueue.status,200);assert.equal(adminQueue.body.pagination.total,3);assert.equal(adminQueue.body.requests.length,1);assert.equal(adminQueue.body.counts.Pending,2);
 assert.equal((await request('/admin/attendance-corrections?page=0',adminToken)).status,400);
 assert.equal((await request('/admin/attendance-corrections?page_size=51',adminToken)).status,400);
 assert.equal((await request('/admin/attendance-corrections?status=Unknown',adminToken)).status,400);
 assert.equal((await request('/admin/attendance-corrections/'+reapply.body.request.request_id+'/audit',inactiveAdminToken)).status,403);

 const originalSave=(AuditLogModel.prototype as any).save;
 (AuditLogModel.prototype as any).save=async function(...args:any[]){if(this.target_type==='AttendanceCorrectionRequest')throw new Error('simulated attendance audit failure');return originalSave.apply(this,args);};
 try{
  const failedReview=await request('/admin/attendance-corrections/'+reapply.body.request.request_id+'/review',adminToken,{method:'PATCH',body:{status:'Approved',review_note:'Verified.'}});
  assert.equal(failedReview.status,500);
 }finally{(AuditLogModel.prototype as any).save=originalSave;}
 assert.equal((await AttendanceModel.findOne({student_id:'ATT-CORR-STUDENT-A',date:d1}).lean())?.status,'Absent','Audit failure must roll back the attendance write.');
 assert.equal((await AttendanceCorrectionRequestModel.findOne({request_id:reapply.body.request.request_id}).lean())?.status,'Pending','Audit failure must roll back the request decision.');

 const approved=await request('/admin/attendance-corrections/'+reapply.body.request.request_id+'/review',adminToken,{method:'PATCH',body:{status:'Approved',review_note:'Attendance register checked.'}});
 assert.equal(approved.status,200,JSON.stringify(approved.body));assert.equal(approved.body.request.status,'Approved');
 assert.equal((await AttendanceModel.findOne({student_id:'ATT-CORR-STUDENT-A',date:d1}).lean())?.status,'Present');
 assert.equal(approved.body.request.reviewed_by_user_id,admin.record_id);
 const audit=await request('/admin/attendance-corrections/'+reapply.body.request.request_id+'/audit',adminToken);
 assert.equal(audit.status,200);assert.ok(audit.body.entries.length>=2);
 const rejected=await request('/admin/attendance-corrections/'+legacyRequest.body.request.request_id+'/review',adminToken,{method:'PATCH',body:{status:'Rejected',review_note:'Please attach supporting evidence.'}});
 assert.equal(rejected.status,200);assert.equal(rejected.body.request.status,'Rejected');
 const rejectWithoutReason=await request('/admin/attendance-corrections/'+legacyRequest.body.request.request_id+'/review',adminToken,{method:'PATCH',body:{status:'Rejected',review_note:' '}});
 assert.equal(rejectWithoutReason.status,400);
 const finalStudent=await request('/student/attendance-corrections',studentToken);
 assert.ok(finalStudent.body.requests.some((row:any)=>row.request_id===reapply.body.request.request_id&&row.status==='Approved'));
 const finalAdmin=await request('/admin/attendance-corrections?status=All',adminToken);
 assert.equal(finalAdmin.body.counts.Approved,1);assert.equal(finalAdmin.body.counts.Rejected,1);assert.equal(finalAdmin.body.counts.Withdrawn,1);
 assert.ok(await AuditLogModel.countDocuments({target_type:'AttendanceCorrectionRequest'})>=5);

 await UserModel.updateOne({record_id:parent.record_id},{$set:{linked_id:'',linked_student_ids:[]}});
 await StudentModel.updateOne({record_id:'ATT-CORR-STUDENT-A'},{$unset:{parent_user_id:1}});
 const afterUnlink=await request('/student/attendance-corrections',parentToken);
 assert.equal(afterUnlink.status,200);assert.equal(afterUnlink.body.pagination.total,0,'Parent history must no longer expose a child after the live link is removed.');
});
