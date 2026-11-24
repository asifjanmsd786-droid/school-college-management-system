import test,{before,after}from'node:test';
import assert from'node:assert/strict';
import express from'express';
import mongoose from'mongoose';
import{router}from'./routes.ts';
import{generateToken}from'./auth.ts';
import{UserModel}from'./models/User.ts';
import{StudentModel}from'./models/Student.ts';
import{StudentProfileUpdateRequestModel}from'./models/StudentProfileUpdateRequest.ts';
import{AuditLogModel}from'./models/AuditLog.ts';

const TEST_DATABASE_NAME='school_management_integration_test';
const mongoUri=process.env.MONGODB_TEST_URI||'';
let server:any,baseUrl='';
function token(user:{id:string;email:string;role:'parent'|'student'|'admin';name:string;linked_id?:string;linked_student_ids?:string[]}){
 return generateToken({...user,linked_student_ids:user.linked_student_ids||[]});
}
async function request(path:string,auth:string,init:{method?:string;body?:unknown}={}){
 const response=await fetch(baseUrl+path,{method:init.method||'GET',headers:{Authorization:'Bearer '+auth,...(init.body===undefined?{}:{'Content-Type':'application/json'})},...(init.body===undefined?{}:{body:JSON.stringify(init.body)})});
 const body=await response.json();
 return{status:response.status,body,cacheControl:response.headers.get('cache-control')||''};
}
before(async()=>{
 if(!mongoUri)return;
 await mongoose.connect(mongoUri,{dbName:TEST_DATABASE_NAME});
 await mongoose.connection.dropDatabase();
 await StudentProfileUpdateRequestModel.createIndexes();
 const app=express();app.use(express.json());app.use(router);
 server=app.listen(0);await new Promise<void>(resolve=>server.once('listening',resolve));
 const address=server.address();baseUrl='http://127.0.0.1:'+address.port;
});
after(async()=>{
 if(server)await new Promise<void>((resolve,reject)=>server.close((error:any)=>error?reject(error):resolve()));
 if(mongoose.connection.readyState)await mongoose.disconnect();
});
test('real MongoDB: profile updates enforce live ownership, atomic approval and stale-value protection',{skip:!mongoUri},async()=>{
 const parent=await UserModel.create({record_id:'PROFILE-PARENT',email:'profile.parent@example.test',password_hash:'test-only',name:'Profile Parent',role:'parent',status:'active',linked_student_ids:['PROFILE-STUDENT']});
 const studentUser=await UserModel.create({record_id:'PROFILE-STUDENT-USER',email:'profile.student@example.test',password_hash:'test-only',name:'Profile Student',role:'student',status:'active',linked_id:'PROFILE-STUDENT'});
 const admin=await UserModel.create({record_id:'PROFILE-ADMIN',email:'profile.admin@example.test',password_hash:'test-only',name:'Profile Admin',role:'admin',status:'active'});
 await StudentModel.create({record_id:'PROFILE-STUDENT',admission_no:'PROFILE-ADM',roll_no:'08',full_name:'Profile Student',father_name:'Profile Parent',gender:'Male',class_name:'Class 8',section:'A',academic_status:'Active',user_id:studentUser.record_id,parent_user_id:parent.record_id,contact_no:'03001234567',address:'Old address',emergency_contact:'03007654321'});
 const parentToken=token({id:parent.record_id!,email:parent.email,role:'parent',name:parent.name,linked_student_ids:['PROFILE-STUDENT']});
 const studentToken=token({id:studentUser.record_id!,email:studentUser.email,role:'student',name:studentUser.name,linked_id:'PROFILE-STUDENT'});
 const adminToken=token({id:admin.record_id!,email:admin.email,role:'admin',name:admin.name});
 const payload={student_id:'PROFILE-STUDENT',changes:{contact_no:'+923001112233',address:'New address'},reason:'My contact details and home address have changed.'};
 const created=await request('/student/profile-update-requests',parentToken,{method:'POST',body:payload});
 assert.equal(created.status,201,JSON.stringify(created.body));
 assert.match(created.cacheControl,/no-store/i);
 const requestId=created.body.request.request_id as string;
 assert.equal((await StudentModel.findOne({record_id:'PROFILE-STUDENT'}).lean())?.address,'Old address','Submission must not modify the official student record.');
 const studentHistory=await request('/student/profile-update-requests',studentToken);
 assert.equal(studentHistory.status,200);
 assert.match(studentHistory.cacheControl,/no-store/i);
 assert.ok(studentHistory.body.requests.some((row:any)=>row.request_id===requestId),'Student can see a request submitted by their parent.');
 const parentHistory=await request('/student/profile-update-requests',parentToken);
 assert.equal(parentHistory.status,200);
 assert.match(parentHistory.cacheControl,/no-store/i);
 assert.ok(parentHistory.body.requests.some((row:any)=>row.request_id===requestId));
 const duplicate=await request('/student/profile-update-requests',studentToken,{method:'POST',body:{...payload,changes:{address:'Another address'}}});
 assert.equal(duplicate.status,409,'Student and parent cannot create duplicate active requests for the same student.');
 const adminQueue=await request('/admin/profile-update-requests',adminToken);
 assert.equal(adminQueue.status,200);
 assert.match(adminQueue.cacheControl,/no-store/i);
 const originalAuditCreate=(AuditLogModel as any).create;
 (AuditLogModel as any).create=async()=>{throw new Error('simulated profile approval audit failure');};
 try{
  const failedReview=await request('/admin/profile-update-requests/'+requestId+'/review',adminToken,{method:'PATCH',body:{status:'Approved',review_note:'Must roll back'}});
  assert.equal(failedReview.status,500);
 }finally{(AuditLogModel as any).create=originalAuditCreate;}
 assert.equal((await StudentModel.findOne({record_id:'PROFILE-STUDENT'}).lean())?.address,'Old address','Failed audit must roll back student field changes.');
 assert.equal((await StudentProfileUpdateRequestModel.findOne({request_id:requestId}).lean())?.status,'Pending','Failed audit must roll back request status.');
 await StudentModel.updateOne({record_id:'PROFILE-STUDENT'},{$set:{address:'Changed by another admin'}});
 const staleReview=await request('/admin/profile-update-requests/'+requestId+'/review',adminToken,{method:'PATCH',body:{status:'Approved',review_note:'Review latest details'}});
 assert.equal(staleReview.status,409,'An outdated proposal must not overwrite newer official student data.');
 assert.equal((await StudentProfileUpdateRequestModel.findOne({request_id:requestId}).lean())?.status,'Pending');
 await StudentModel.updateOne({record_id:'PROFILE-STUDENT'},{$set:{address:'Old address'}});
 const approved=await request('/admin/profile-update-requests/'+requestId+'/review',adminToken,{method:'PATCH',body:{status:'Approved',review_note:'Verified by school office.'}});
 assert.equal(approved.status,200,JSON.stringify(approved.body));
 assert.match(approved.cacheControl,/no-store/i);
 const updatedStudent=await StudentModel.findOne({record_id:'PROFILE-STUDENT'}).lean();
 assert.equal(updatedStudent?.contact_no,'+923001112233');
 assert.equal(updatedStudent?.address,'New address');
 assert.equal((await StudentProfileUpdateRequestModel.findOne({request_id:requestId}).lean())?.status,'Approved');
 const originalAuditForSubmit=(AuditLogModel as any).create;
 (AuditLogModel as any).create=async()=>{throw new Error('simulated profile request audit failure');};
 try{
  const failedSubmit=await request('/student/profile-update-requests',studentToken,{method:'POST',body:{...payload,changes:{emergency_contact:'+923009998877'}}});
  assert.equal(failedSubmit.status,500);
 }finally{(AuditLogModel as any).create=originalAuditForSubmit;}
 assert.equal(await StudentProfileUpdateRequestModel.countDocuments({student_id:'PROFILE-STUDENT',status:'Pending'}),0,'Failed audit must roll back profile request creation.');
 const next=await request('/student/profile-update-requests',studentToken,{method:'POST',body:{...payload,changes:{emergency_contact:'+923009998877'}}});
 assert.equal(next.status,201);
 const rejected=await request('/admin/profile-update-requests/'+next.body.request.request_id+'/review',adminToken,{method:'PATCH',body:{status:'Rejected',review_note:'Please provide supporting proof.'}});
 assert.equal(rejected.status,200);
 await UserModel.updateOne({record_id:'PROFILE-PARENT'},{$set:{linked_student_ids:[],linked_id:''}});
 await StudentModel.updateOne({record_id:'PROFILE-STUDENT'},{$set:{parent_user_id:''}});
 const parentHistoryAfterUnlink=await request('/student/profile-update-requests',parentToken);
 assert.equal(parentHistoryAfterUnlink.status,200);
 assert.equal(parentHistoryAfterUnlink.body.requests.length,0);
 const submitAfterUnlink=await request('/student/profile-update-requests',parentToken,{method:'POST',body:payload});
 assert.equal(submitAfterUnlink.status,403);
 const studentHistoryAfterUnlink=await request('/student/profile-update-requests',studentToken);
 assert.equal(studentHistoryAfterUnlink.status,200);
 assert.equal(studentHistoryAfterUnlink.body.requests.length,2,'Student retains access to their own profile history.');
});
