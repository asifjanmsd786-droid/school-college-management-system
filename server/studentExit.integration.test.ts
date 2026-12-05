import test,{before,after}from'node:test';
import assert from'node:assert/strict';
import express from'express';
import mongoose from'mongoose';
import{router}from'./routes.ts';
import{generateToken}from'./auth.ts';
import{UserModel}from'./models/User.ts';
import{StudentModel}from'./models/Student.ts';
import{StudentExitRequestModel}from'./models/StudentExitRequest.ts';
import{AuditLogModel}from'./models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME='school_management_integration_test';
const TEST_DATABASE_NAME='school_mgmt_it_student_exit_'+process.pid;
const mongoUri=process.env.MONGODB_TEST_URI||'';
let server:any,baseUrl='';
const token=(id:string,email:string,role:'student'|'parent'|'admin'|'super_admin'|'teacher',name:string,linkedId?:string,linkedStudentIds:string[]=[])=>
 generateToken({id,email,role,name,linked_id:linkedId,linked_student_ids:linkedStudentIds});
async function request(path:string,auth:string,init:{method?:string;body?:unknown}={}){
 const response=await fetch(baseUrl+path,{method:init.method||'GET',headers:{Authorization:'Bearer '+auth,...(init.body===undefined?{}:{'Content-Type':'application/json'})},...(init.body===undefined?{}:{body:JSON.stringify(init.body)})});
 const raw=await response.text();let body:any=null;try{body=raw?JSON.parse(raw):null;}catch{body=raw;}
 return{status:response.status,body,cacheControl:response.headers.get('cache-control')||''};
}

before(async()=>{
 if(!mongoUri)throw new Error('MONGODB_TEST_URI is required for student exit integration tests.');
 const parsed=new URL(mongoUri);
 if(!['127.0.0.1','localhost'].includes(parsed.hostname)||parsed.pathname.replace(/^\//,'')!==BASE_TEST_DATABASE_NAME)throw new Error('Student exit tests may only use localhost and the isolated integration-test database.');
 if(!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)throw new Error('A dedicated test JWT_SECRET is required.');
 parsed.pathname='/'+TEST_DATABASE_NAME;
 await mongoose.connect(parsed.toString());
 await mongoose.connection.db!.dropDatabase();
 await Promise.all([UserModel.init(),StudentModel.init(),StudentExitRequestModel.init(),AuditLogModel.init()]);
 await StudentExitRequestModel.createIndexes();
 const app=express();app.use(express.json());app.use(router);
 server=app.listen(0,'127.0.0.1');
 await new Promise<void>((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
 baseUrl='http://127.0.0.1:'+server.address().port;
});

after(async()=>{
 if(server)await new Promise<void>((resolve,reject)=>server.close((err:Error|undefined)=>err?reject(err):resolve()));
 if(mongoose.connection.readyState===1){await mongoose.connection.db!.dropDatabase();await mongoose.disconnect();}
});

test('student transfer and withdrawal requests enforce six clearances, live ownership and admin approval',async()=>{
 const studentA=await UserModel.create({record_id:'EXIT-STUDENT-USER-A',email:'exit-student-a@example.test',password_hash:'integration-only',name:'Exit Student A',role:'student',status:'active',linked_id:'EXIT-STUDENT-A'});
 const studentB=await UserModel.create({record_id:'EXIT-STUDENT-USER-B',email:'exit-student-b@example.test',password_hash:'integration-only',name:'Exit Student B',role:'student',status:'active',linked_id:'EXIT-STUDENT-B'});
 const parent=await UserModel.create({record_id:'EXIT-PARENT',email:'exit-parent@example.test',password_hash:'integration-only',name:'Exit Parent',role:'parent',status:'active',linked_id:'EXIT-STUDENT-A',linked_student_ids:['EXIT-STUDENT-A','EXIT-ADM-LEGACY']});
 const outsider=await UserModel.create({record_id:'EXIT-OUTSIDER',email:'exit-outsider@example.test',password_hash:'integration-only',name:'Outsider Parent',role:'parent',status:'active',linked_id:'EXIT-STUDENT-B',linked_student_ids:['EXIT-STUDENT-B']});
 const admin=await UserModel.create({record_id:'EXIT-ADMIN',email:'exit-admin@example.test',password_hash:'integration-only',name:'Exit Admin',role:'admin',status:'active'});
 const inactiveAdmin=await UserModel.create({record_id:'EXIT-INACTIVE-ADMIN',email:'exit-inactive-admin@example.test',password_hash:'integration-only',name:'Inactive Exit Admin',role:'admin',status:'inactive'});
 await StudentModel.create([
  {record_id:'EXIT-STUDENT-A',user_id:studentA.record_id,admission_no:'EXIT-ADM-A',roll_no:'E-01',full_name:'Exit Student A',father_name:'Parent A',gender:'Male',class_name:'Class 8',section:'A',parent_user_id:parent.record_id,academic_status:'Active'},
  {record_id:'EXIT-STUDENT-B',user_id:studentB.record_id,admission_no:'EXIT-ADM-B',roll_no:'E-02',full_name:'Exit Student B',father_name:'Parent B',gender:'Female',class_name:'Class 7',section:'B',academic_status:'Active'},
  {record_id:'EXIT-STUDENT-LEGACY',admission_no:'EXIT-ADM-LEGACY',roll_no:'E-03',full_name:'Legacy Exit Student',father_name:'Parent A',gender:'Male',class_name:'Class 6',section:'A',parent_user_id:parent.record_id,academic_status:'Active'},
 ]);
 const studentAToken=token(studentA.record_id!,studentA.email,'student',studentA.name,'EXIT-STUDENT-A');
 const studentBToken=token(studentB.record_id!,studentB.email,'student',studentB.name,'EXIT-STUDENT-B');
 const parentToken=token(parent.record_id!,parent.email,'parent',parent.name,'EXIT-STUDENT-B',['EXIT-STUDENT-B']);
 const outsiderToken=token(outsider.record_id!,outsider.email,'parent',outsider.name,'EXIT-STUDENT-B',['EXIT-STUDENT-B']);
 const adminToken=token(admin.record_id!,admin.email,'admin',admin.name);
 const inactiveAdminToken=token(inactiveAdmin.record_id!,inactiveAdmin.email,'admin',inactiveAdmin.name);
 const teacherToken=token('EXIT-TEACHER','exit-teacher@example.test','teacher','Exit Teacher');
 const date=new Date(Date.now()+14*86400000).toISOString().slice(0,10);
 const payload={student_id:'EXIT-STUDENT-A',exit_type:'Transfer',effective_date:date,destination_school:'New City Public School',reason:'Family is relocating to another city for employment.'};

 assert.equal((await request('/admin/student-exit-requests',inactiveAdminToken)).status,403);
 assert.equal((await request('/admin/student-exit-requests',teacherToken)).status,403);
 assert.equal((await request('/student/exit-requests',teacherToken)).status,403);
 assert.equal((await request('/student/exit-requests',outsiderToken,{method:'POST',body:payload})).status,403);
 assert.equal((await request('/student/exit-requests',studentAToken,{method:'POST',body:{...payload,student_id:'EXIT-STUDENT-B'}})).status,403);

 const created=await request('/student/exit-requests',studentAToken,{method:'POST',body:payload});
 assert.equal(created.status,201,JSON.stringify(created.body));
 const requestId=created.body.request.request_id;
 assert.equal(created.body.request.status,'PendingClearance');
 assert.equal(created.body.request.clearances.inventory.status,'Pending');
 assert.equal(created.body.request.clearances.documents.status,'Pending');
 assert.equal((await request('/student/exit-requests',parentToken,{method:'POST',body:payload})).status,409);
 assert.equal((await request('/student/exit-requests/'+requestId+'/cancel',parentToken,{method:'PATCH'})).status,403,'A linked parent cannot cancel a request submitted by the student.');

 const legacyParentRequest=await request('/student/exit-requests',parentToken,{method:'POST',body:{...payload,student_id:'EXIT-ADM-LEGACY'}});
 assert.equal(legacyParentRequest.status,201,'Live parent links resolve legacy children by admission number.');
 assert.equal((await UserModel.findOne({record_id:parent.record_id}).select('+authorization_revision').lean())?.authorization_revision,1,'Transactional parent actions must write the live parent record to serialize against concurrent unlink operations.');
 const legacyParentCancel=await request('/student/exit-requests/'+legacyParentRequest.body.request.request_id+'/cancel',parentToken,{method:'PATCH'});
 assert.equal(legacyParentCancel.status,200);assert.equal(legacyParentCancel.body.request.status,'Cancelled');
 const studentHistory=await request('/student/exit-requests',studentAToken);
 const parentHistory=await request('/student/exit-requests',parentToken);
 assert.equal(studentHistory.status,200);assert.equal(studentHistory.body.requests.length,1);
 assert.equal(parentHistory.status,200);assert.ok(parentHistory.body.requests.some((row:any)=>row.request_id===requestId));
 assert.match(parentHistory.cacheControl,/no-store/i);

 const second=await request('/student/exit-requests',studentBToken,{method:'POST',body:{...payload,student_id:'EXIT-STUDENT-B',exit_type:'Withdrawal'}});
 assert.equal(second.status,201);
 const adminPageOne=await request('/admin/student-exit-requests?status=All&page=1&limit=1',adminToken);
 const adminPageTwo=await request('/admin/student-exit-requests?status=All&page=2&limit=1',adminToken);
 assert.equal(adminPageOne.status,200);assert.equal(adminPageOne.body.total,3);assert.equal(adminPageOne.body.requests.length,1);assert.ok(adminPageOne.body.has_more);
 assert.equal(adminPageTwo.body.requests.length,1);assert.ok(adminPageTwo.body.has_more);
 assert.equal(adminPageOne.body.status_counts.PendingClearance,2);
 assert.equal(adminPageOne.body.status_counts.Cancelled,1);
 assert.equal((await request('/admin/student-exit-requests?status=Unknown',adminToken)).status,400);
 assert.equal((await request('/admin/student-exit-requests?page=0',adminToken)).status,400);
 assert.equal((await request('/student/exit-requests?page=0',studentAToken)).status,400);

 const studentBCancel=await request('/student/exit-requests/'+second.body.request.request_id+'/cancel',studentBToken,{method:'PATCH'});
 assert.equal(studentBCancel.status,200);assert.equal(studentBCancel.body.request.status,'Cancelled');
 const studentBReapply=await request('/student/exit-requests',studentBToken,{method:'POST',body:{...payload,student_id:'EXIT-STUDENT-B',exit_type:'Withdrawal'}});
 assert.equal(studentBReapply.status,201,'Cancelled requests release the active-request slot.');

 const originalAuditCreate=(AuditLogModel as any).create;
 (AuditLogModel as any).create=async()=>{throw new Error('simulated exit clearance audit failure');};
 try{
  const failedClearance=await request('/admin/student-exit-requests/'+requestId+'/clearance',adminToken,{method:'PATCH',body:{department:'finance',status:'Cleared',note:'Checked'}});
  assert.equal(failedClearance.status,500);
 }finally{(AuditLogModel as any).create=originalAuditCreate;}
 const unchanged=await StudentExitRequestModel.findOne({request_id:requestId}).lean();
 assert.equal(unchanged?.status,'PendingClearance');
 assert.equal(unchanged?.clearances.finance.status,'Pending','Audit failure must roll back the clearance update.');
 const approveBeforeClearance=await request('/admin/student-exit-requests/'+requestId+'/decision',adminToken,{method:'PATCH',body:{status:'Approved',decision_note:'Premature approval attempt.'}});
 assert.equal(approveBeforeClearance.status,409,'The API must revalidate all six checklist entries before approval.');

 assert.equal((await request('/admin/student-exit-requests/'+requestId+'/clearance',inactiveAdminToken,{method:'PATCH',body:{department:'finance',status:'Cleared'}})).status,403);
 assert.equal((await request('/admin/student-exit-requests/'+requestId+'/clearance',adminToken,{method:'PATCH',body:{department:'payroll',status:'Cleared'}})).status,400);
 assert.equal((await request('/admin/student-exit-requests/'+requestId+'/clearance',adminToken,{method:'PATCH',body:{department:'finance',status:'Waived',note:' '}})).status,400);
 const clearances=[
  {department:'finance',status:'Cleared',note:'No outstanding fees.'},
  {department:'library',status:'Waived',note:'No library books were issued.'},
  {department:'transport',status:'Cleared',note:'Transport pass closed.'},
  {department:'inventory',status:'Waived',note:'No inventory issued.'},
  {department:'academic',status:'Cleared',note:'Academic records verified.'},
  {department:'documents',status:'Cleared',note:'Documents checked and returned.'},
 ];
 for(const item of clearances){
  const result=await request('/admin/student-exit-requests/'+requestId+'/clearance',adminToken,{method:'PATCH',body:item});
  assert.equal(result.status,200,JSON.stringify(result.body));
 }
 const ready=await StudentExitRequestModel.findOne({request_id:requestId}).lean();
 assert.equal(ready?.status,'ReadyForApproval');
 const rejectedWithoutReason=await request('/admin/student-exit-requests/'+requestId+'/decision',adminToken,{method:'PATCH',body:{status:'Rejected',decision_note:' '}});
 assert.equal(rejectedWithoutReason.status,400);
 const approved=await request('/admin/student-exit-requests/'+requestId+'/decision',adminToken,{method:'PATCH',body:{status:'Approved',decision_note:'All six departments cleared or waived.'}});
 assert.equal(approved.status,200,JSON.stringify(approved.body));
 assert.equal(approved.body.request.status,'Approved');
 const studentStillActive=await StudentModel.findOne({record_id:'EXIT-STUDENT-A'}).lean();
 assert.equal(studentStillActive?.academic_status,'Active','Final approval must not silently alter student enrollment status.');
 const newAfterApproval=await request('/student/exit-requests',parentToken,{method:'POST',body:{...payload,exit_type:'Withdrawal',destination_school:''}});
 assert.equal(newAfterApproval.status,201,'Final approval releases the active request slot.');

 const rejected=await request('/admin/student-exit-requests/'+studentBReapply.body.request.request_id+'/decision',adminToken,{method:'PATCH',body:{status:'Rejected',decision_note:'Please return the school property first.'}});
 assert.equal(rejected.status,200);assert.equal(rejected.body.request.status,'Rejected');
 const finalQueue=await request('/admin/student-exit-requests?status=All',adminToken);
 assert.equal(finalQueue.body.status_counts.Approved,1);
 assert.equal(finalQueue.body.status_counts.Rejected,1);
 assert.equal(finalQueue.body.status_counts.Cancelled,2);
 assert.equal(finalQueue.body.status_counts.PendingClearance,1);
 const finalHistory=await request('/student/exit-requests',studentAToken);
 assert.ok(finalHistory.body.requests.some((row:any)=>row.request_id===requestId&&row.status==='Approved'));
 assert.ok(finalHistory.body.requests.some((row:any)=>row.request_id===newAfterApproval.body.request.request_id));
 assert.ok(await AuditLogModel.countDocuments({target_type:'StudentExitRequest'})>=12);

 await UserModel.updateOne({record_id:parent.record_id},{$set:{linked_id:'',linked_student_ids:[]}});
 await StudentModel.updateOne({record_id:'EXIT-STUDENT-A'},{$unset:{parent_user_id:1}});
 assert.equal((await request('/student/exit-requests',parentToken)).status,403,'Parent access must stop after the live child link is removed.');
});
