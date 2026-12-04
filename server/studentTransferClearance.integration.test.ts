import test,{before,after}from'node:test';
import assert from'node:assert/strict';
import express from'express';
import mongoose from'mongoose';
import{router}from'./routes.ts';
import{generateToken}from'./auth.ts';
import{UserModel}from'./models/User.ts';
import{StudentModel}from'./models/Student.ts';
import{StudentTransferClearanceModel}from'./models/StudentTransferClearance.ts';
import{AuditLogModel}from'./models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME='school_management_integration_test';
const TEST_DATABASE_NAME='school_mgmt_it_clearance_'+process.pid;
const mongoUri=process.env.MONGODB_TEST_URI||'';
let server:any,baseUrl='';
const token=(id:string,email:string,role:'student'|'parent'|'admin'|'teacher',name:string,linkedId?:string,linkedStudentIds:string[]=[])=>
 generateToken({id,email,role,name,linked_id:linkedId,linked_student_ids:linkedStudentIds});
async function request(path:string,auth:string,init:{method?:string;body?:unknown}={}){
 const response=await fetch(baseUrl+path,{method:init.method||'GET',headers:{Authorization:'Bearer '+auth,...(init.body===undefined?{}:{'Content-Type':'application/json'})},...(init.body===undefined?{}:{body:JSON.stringify(init.body)})});
 const raw=await response.text();let body:any=null;try{body=raw?JSON.parse(raw):null;}catch{body=raw;}
 return{status:response.status,body,cacheControl:response.headers.get('cache-control')||''};
}

before(async()=>{
 if(!mongoUri)throw new Error('MONGODB_TEST_URI is required for transfer-clearance integration tests.');
 const parsed=new URL(mongoUri);
 if(!['127.0.0.1','localhost'].includes(parsed.hostname)||parsed.pathname.replace(/^\//,'')!==BASE_TEST_DATABASE_NAME)throw new Error('Clearance tests may only use localhost and the isolated integration-test database.');
 if(!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)throw new Error('A dedicated test JWT_SECRET is required.');
 parsed.pathname='/'+TEST_DATABASE_NAME;
 await mongoose.connect(parsed.toString());
 await mongoose.connection.db!.dropDatabase();
 await Promise.all([UserModel.init(),StudentModel.init(),StudentTransferClearanceModel.init(),AuditLogModel.init()]);
 await StudentTransferClearanceModel.createIndexes();
 const app=express();app.use(express.json());app.use(router);
 server=app.listen(0,'127.0.0.1');
 await new Promise<void>(resolve=>server.once('listening',resolve));
 baseUrl='http://127.0.0.1:'+server.address().port;
});

after(async()=>{
 if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));
 if(mongoose.connection.readyState===1){await mongoose.connection.db!.dropDatabase();await mongoose.disconnect();}
});

test('transfer and withdrawal clearance enforces live ownership, checklist completion and audit lifecycle',async()=>{
 const studentUser=await UserModel.create({record_id:'CLR-STUDENT-USER',email:'clr-student@example.test',password_hash:'integration-only',name:'Clearance Student',role:'student',status:'active',linked_id:'CLR-STUDENT-A'});
 const otherStudentUser=await UserModel.create({record_id:'CLR-OTHER-STUDENT-USER',email:'clr-other@example.test',password_hash:'integration-only',name:'Other Clearance Student',role:'student',status:'active',linked_id:'CLR-STUDENT-B'});
 const parentUser=await UserModel.create({record_id:'CLR-PARENT-USER',email:'clr-parent@example.test',password_hash:'integration-only',name:'Clearance Parent',role:'parent',status:'active',linked_id:'CLR-STUDENT-A',linked_student_ids:['CLR-STUDENT-A','CLR-ADM-LEGACY']});
 const outsiderParent=await UserModel.create({record_id:'CLR-OUTSIDER-PARENT',email:'clr-outsider@example.test',password_hash:'integration-only',name:'Outsider Parent',role:'parent',status:'active',linked_id:'CLR-STUDENT-B',linked_student_ids:['CLR-STUDENT-B']});
 const admin=await UserModel.create({record_id:'CLR-ADMIN',email:'clr-admin@example.test',password_hash:'integration-only',name:'Clearance Admin',role:'admin',status:'active'});
 const inactiveAdmin=await UserModel.create({record_id:'CLR-INACTIVE-ADMIN',email:'clr-inactive-admin@example.test',password_hash:'integration-only',name:'Inactive Admin',role:'admin',status:'inactive'});
 await StudentModel.create([
  {record_id:'CLR-STUDENT-A',user_id:studentUser.record_id,admission_no:'CLR-ADM-A',roll_no:'C-01',full_name:'Clearance Student A',father_name:'Parent A',gender:'Male',class_name:'Class 8',section:'A',parent_user_id:parentUser.record_id,academic_status:'Active'},
  {record_id:'CLR-STUDENT-B',user_id:otherStudentUser.record_id,admission_no:'CLR-ADM-B',roll_no:'C-02',full_name:'Clearance Student B',father_name:'Parent B',gender:'Female',class_name:'Class 7',section:'B',academic_status:'Active'},
  {record_id:'CLR-STUDENT-LEGACY',admission_no:'CLR-ADM-LEGACY',roll_no:'C-03',full_name:'Legacy Clearance Student',father_name:'Parent A',gender:'Male',class_name:'Class 6',section:'A',parent_user_id:parentUser.record_id,academic_status:'Active'},
 ]);
 const studentToken=token(studentUser.record_id!,studentUser.email,'student',studentUser.name,'CLR-STUDENT-A');
 const otherStudentToken=token(otherStudentUser.record_id!,otherStudentUser.email,'student',otherStudentUser.name,'CLR-STUDENT-B');
 const parentToken=token(parentUser.record_id!,parentUser.email,'parent',parentUser.name,'CLR-STUDENT-B',['CLR-STUDENT-B']);
 const outsiderToken=token(outsiderParent.record_id!,outsiderParent.email,'parent',outsiderParent.name,'CLR-STUDENT-B',['CLR-STUDENT-B']);
 const adminToken=token(admin.record_id!,admin.email,'admin',admin.name);
 const inactiveAdminToken=token(inactiveAdmin.record_id!,inactiveAdmin.email,'admin',inactiveAdmin.name);
 const payload={student_id:'CLR-STUDENT-A',request_type:'Transfer',reason:'Family is relocating to another city for employment.',destination_school:'New City Public School'};

 assert.equal((await request('/student/transfer-clearance',token('CLR-TEACHER','clr-teacher@example.test','teacher','Teacher'),{method:'POST',body:payload})).status,403);
 assert.equal((await request('/admin/transfer-clearance',inactiveAdminToken)).status,403);
 assert.equal((await request('/student/transfer-clearance',outsiderToken,{method:'POST',body:payload})).status,403);
 assert.equal((await request('/student/transfer-clearance',studentToken,{method:'POST',body:{...payload,student_id:'CLR-STUDENT-B'}})).status,403);

 const created=await request('/student/transfer-clearance',studentToken,{method:'POST',body:payload});
 assert.equal(created.status,201,JSON.stringify(created.body));
 const requestId=created.body.request.request_id;
 assert.equal((await request('/admin/transfer-clearance/'+requestId+'/checklist',inactiveAdminToken,{method:'PATCH',body:{department:'Library',status:'Cleared'}})).status,403);
 assert.equal((await request('/admin/transfer-clearance/'+requestId+'/checklist',adminToken,{method:'PATCH',body:{department:'Payroll',status:'Cleared'}})).status,400);
 assert.equal(created.body.request.status,'Pending');
 assert.equal(created.body.request.checklist.length,6);
 assert.equal((await request('/student/transfer-clearance',parentToken,{method:'POST',body:payload})).status,409,'A parent cannot create a second active request for the same child.');
 assert.equal((await request('/student/transfer-clearance/'+requestId+'/withdraw',parentToken,{method:'POST'})).status,403,'A linked parent cannot withdraw a request created by the student.');
 const studentHistory=await request('/student/transfer-clearance',studentToken);
 const parentHistory=await request('/student/transfer-clearance',parentToken);
 assert.equal(studentHistory.status,200);assert.equal(studentHistory.body.requests.length,1);
 assert.equal(parentHistory.status,200);assert.ok(parentHistory.body.requests.some((row:any)=>row.request_id===requestId));
 const legacyParentRequest=await request('/student/transfer-clearance',parentToken,{method:'POST',body:{student_id:'CLR-ADM-LEGACY',request_type:'Transfer',reason:'Family is relocating to another city for employment.',destination_school:'New City Public School'}});
 assert.equal(legacyParentRequest.status,201,'Live parent links may resolve a legacy child by admission number.');
 const legacyParentWithdraw=await request('/student/transfer-clearance/'+legacyParentRequest.body.request.request_id+'/withdraw',parentToken,{method:'POST'});
 assert.equal(legacyParentWithdraw.status,200);assert.equal(legacyParentWithdraw.body.request.status,'Withdrawn');
 assert.match(studentHistory.cacheControl,/no-store/i);
 const invalidRequest=await request('/student/transfer-clearance',studentToken,{method:'POST',body:{...payload,reason:'short'}});
 assert.equal(invalidRequest.status,400);

 const second=await request('/student/transfer-clearance',otherStudentToken,{method:'POST',body:{student_id:'CLR-STUDENT-B',request_type:'Withdrawal',reason:'Student will continue studies at another institution.'}});
 assert.equal(second.status,201);
 const adminQueue=await request('/admin/transfer-clearance?status=All&page=1&limit=1',adminToken);
 assert.equal(adminQueue.status,200);assert.equal(adminQueue.body.total,3);assert.equal(adminQueue.body.requests.length,1);assert.ok(adminQueue.body.has_more);
 assert.equal(adminQueue.body.status_counts.Pending,2);assert.equal(adminQueue.body.status_counts.Withdrawn,1);
 const adminPageTwo=await request('/admin/transfer-clearance?status=All&page=2&limit=1',adminToken);
 const adminPageThree=await request('/admin/transfer-clearance?status=All&page=3&limit=1',adminToken);
 assert.equal(adminPageTwo.body.requests.length,1);assert.ok(adminPageTwo.body.has_more);assert.equal(adminPageThree.body.requests.length,1);assert.equal(adminPageThree.body.has_more,false);
 assert.equal((await request('/admin/transfer-clearance?status=Unknown',adminToken)).status,400);
 assert.equal((await request('/admin/transfer-clearance?page=0',adminToken)).status,400);
 assert.equal((await request('/student/transfer-clearance?page=0',studentToken)).status,400);

 const withdraw=await request('/student/transfer-clearance/'+second.body.request.request_id+'/withdraw',otherStudentToken,{method:'POST'});
 assert.equal(withdraw.status,200);assert.equal(withdraw.body.request.status,'Withdrawn');
 const secondReapply=await request('/student/transfer-clearance',otherStudentToken,{method:'POST',body:{student_id:'CLR-STUDENT-B',request_type:'Withdrawal',reason:'Student will continue studies at another institution.'}});
 assert.equal(secondReapply.status,201,'Withdrawal must release the active request slot.');

 const originalAuditCreate=(AuditLogModel as any).create;
 (AuditLogModel as any).create=async()=>{throw new Error('simulated clearance audit failure');};
 try{
  const failedChecklist=await request('/admin/transfer-clearance/'+requestId+'/checklist',adminToken,{method:'PATCH',body:{department:'Library',status:'Cleared',note:'Books returned'}});
  assert.equal(failedChecklist.status,500);
 }finally{(AuditLogModel as any).create=originalAuditCreate;}
 const unchanged=await StudentTransferClearanceModel.findOne({request_id:requestId}).lean();
 assert.equal(unchanged?.status,'Pending');
 assert.equal(unchanged?.checklist.find(x=>x.department==='Library')?.status,'Pending','Audit failure must roll back checklist changes.');

 const beforeComplete=await request('/admin/transfer-clearance/'+requestId+'/complete',adminToken,{method:'PATCH',body:{}});
 assert.equal(beforeComplete.status,409,'Final clearance must be blocked until every department is resolved.');
 const checklist=[
  {department:'Library',status:'Cleared',note:'All library books returned.'},
  {department:'Fees',status:'Cleared',note:'No outstanding balance.'},
  {department:'Transport',status:'Cleared',note:'Transport pass closed.'},
  {department:'Inventory',status:'NotApplicable',note:'No issued inventory.'},
  {department:'Academic',status:'Cleared',note:'Academic records checked.'},
  {department:'Documents',status:'Cleared',note:'Original documents accounted for.'},
 ];
 for(const item of checklist){
  const updated=await request('/admin/transfer-clearance/'+requestId+'/checklist',adminToken,{method:'PATCH',body:item});
  assert.equal(updated.status,200,JSON.stringify(updated.body));
  assert.equal(updated.body.request.status,'InProgress');
 }
 const completed=await request('/admin/transfer-clearance/'+requestId+'/complete',adminToken,{method:'PATCH',body:{}});
 assert.equal(completed.status,200,JSON.stringify(completed.body));
 assert.equal(completed.body.request.status,'Cleared');
 assert.match(completed.body.request.clearance_number,/^CLR-\d{8}-[A-F0-9]{8}$/);
 assert.ok(completed.body.request.cleared_at);
 const studentStillActive=await StudentModel.findOne({record_id:'CLR-STUDENT-A'}).lean();
 assert.equal(studentStillActive?.academic_status,'Active','Clearance must not silently change enrollment status.');
 const clearedWithdraw=await request('/student/transfer-clearance/'+requestId+'/withdraw',studentToken,{method:'POST'});
 assert.equal(clearedWithdraw.status,409);
 const reapplyAfterClear=await request('/student/transfer-clearance',parentToken,{method:'POST',body:{...payload,request_type:'Withdrawal',destination_school:''}});
 assert.equal(reapplyAfterClear.status,201,'A completed clearance must release the active request slot.');

 const rejected=await request('/admin/transfer-clearance/'+secondReapply.body.request.request_id+'/reject',adminToken,{method:'PATCH',body:{reason:'Please provide the required original documents.'}});
 assert.equal(rejected.status,200);assert.equal(rejected.body.request.status,'Rejected');
 const rejectionWithoutReason=await request('/admin/transfer-clearance/'+reapplyAfterClear.body.request.request_id+'/reject',adminToken,{method:'PATCH',body:{reason:' '}});
 assert.equal(rejectionWithoutReason.status,400);
 const finalAdmin=await request('/admin/transfer-clearance?status=All',adminToken);
 assert.equal(finalAdmin.body.status_counts.Cleared,1);
 assert.equal(finalAdmin.body.status_counts.Rejected,1);
 assert.equal(finalAdmin.body.status_counts.Withdrawn,2);
 assert.equal(finalAdmin.body.status_counts.Pending,1);
 const finalStudent=await request('/student/transfer-clearance',studentToken);
 assert.ok(finalStudent.body.requests.some((row:any)=>row.clearance_number===completed.body.request.clearance_number));
 assert.ok(finalStudent.body.requests.some((row:any)=>row.request_id===reapplyAfterClear.body.request.request_id));
 const auditCount=await AuditLogModel.countDocuments({target_type:'StudentTransferClearance'});
 assert.ok(auditCount>=10,'Every create, withdrawal, checklist change, completion and rejection must be audited.');

 await UserModel.updateOne({record_id:parentUser.record_id},{$set:{linked_id:'',linked_student_ids:[]}});
 await StudentModel.updateOne({record_id:'CLR-STUDENT-A'},{$unset:{parent_user_id:1}});
 assert.equal((await request('/student/transfer-clearance',parentToken)).status,403,'Parent access must stop when the live child link is removed.');
});
