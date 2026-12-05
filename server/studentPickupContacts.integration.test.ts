import test,{before,after}from'node:test';
import assert from'node:assert/strict';
import express from'express';
import mongoose from'mongoose';
import{router}from'./routes.ts';
import{generateToken}from'./auth.ts';
import{UserModel}from'./models/User.ts';
import{StudentModel}from'./models/Student.ts';
import{StudentPickupContactModel}from'./models/StudentPickupContact.ts';
import{AuditLogModel}from'./models/AuditLog.ts';

const BASE_TEST_DATABASE_NAME='school_management_integration_test';
const TEST_DATABASE_NAME='school_mgmt_it_pickup_'+process.pid;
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
 if(!mongoUri)throw new Error('MONGODB_TEST_URI is required for pickup-contact integration tests.');
 const parsed=new URL(mongoUri);
 if(!['127.0.0.1','localhost'].includes(parsed.hostname)||parsed.pathname.replace(/^\//,'')!==BASE_TEST_DATABASE_NAME)throw new Error('Pickup tests may only use localhost and the isolated integration-test database.');
 if(!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)throw new Error('A dedicated test JWT_SECRET is required.');
 parsed.pathname='/'+TEST_DATABASE_NAME;
 await mongoose.connect(parsed.toString());
 await mongoose.connection.db!.dropDatabase();
 await Promise.all([UserModel.init(),StudentModel.init(),StudentPickupContactModel.init(),AuditLogModel.init()]);
 await StudentPickupContactModel.createIndexes();
 const app=express();app.use(express.json());app.use(router);
 server=app.listen(0,'127.0.0.1');
 await new Promise<void>((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
 baseUrl='http://127.0.0.1:'+server.address().port;
});

after(async()=>{
 if(server)await new Promise<void>((resolve,reject)=>server.close((err:Error|undefined)=>err?reject(err):resolve()));
 if(mongoose.connection.readyState===1){await mongoose.connection.db!.dropDatabase();await mongoose.disconnect();}
});

test('authorized pickup contacts enforce live parent links, approval, revocation and pagination',async()=>{
 const parentA=await UserModel.create({record_id:'PICKUP-PARENT-A',email:'pickup-parent-a@example.test',password_hash:'integration-only',name:'Pickup Parent A',role:'parent',status:'active',linked_id:'PICKUP-STUDENT-A',linked_student_ids:['PICKUP-STUDENT-A','PICKUP-ADM-LEGACY']});
 const parentB=await UserModel.create({record_id:'PICKUP-PARENT-B',email:'pickup-parent-b@example.test',password_hash:'integration-only',name:'Pickup Parent B',role:'parent',status:'active',linked_id:'PICKUP-STUDENT-B',linked_student_ids:['PICKUP-STUDENT-B']});
 const studentA=await UserModel.create({record_id:'PICKUP-STUDENT-USER-A',email:'pickup-student-a@example.test',password_hash:'integration-only',name:'Pickup Student A',role:'student',status:'active',linked_id:'PICKUP-STUDENT-A'});
 const studentB=await UserModel.create({record_id:'PICKUP-STUDENT-USER-B',email:'pickup-student-b@example.test',password_hash:'integration-only',name:'Pickup Student B',role:'student',status:'active',linked_id:'PICKUP-STUDENT-B'});
 const admin=await UserModel.create({record_id:'PICKUP-ADMIN',email:'pickup-admin@example.test',password_hash:'integration-only',name:'Pickup Admin',role:'admin',status:'active'});
 const inactiveAdmin=await UserModel.create({record_id:'PICKUP-INACTIVE-ADMIN',email:'pickup-inactive-admin@example.test',password_hash:'integration-only',name:'Inactive Pickup Admin',role:'admin',status:'inactive'});
 await StudentModel.create([
  {record_id:'PICKUP-STUDENT-A',user_id:studentA.record_id,admission_no:'PICKUP-ADM-A',roll_no:'P-01',full_name:'Pickup Student A',father_name:'Parent A',gender:'Male',class_name:'Class 8',section:'A',parent_user_id:parentA.record_id,academic_status:'Active'},
  {record_id:'PICKUP-STUDENT-B',user_id:studentB.record_id,admission_no:'PICKUP-ADM-B',roll_no:'P-02',full_name:'Pickup Student B',father_name:'Parent B',gender:'Female',class_name:'Class 7',section:'B',parent_user_id:parentB.record_id,academic_status:'Active'},
  {record_id:'PICKUP-STUDENT-LEGACY',admission_no:'PICKUP-ADM-LEGACY',roll_no:'P-03',full_name:'Legacy Pickup Student',father_name:'Parent A',gender:'Male',class_name:'Class 6',section:'A',parent_user_id:parentA.record_id,academic_status:'Active'},
 ]);
 const parentAToken=token(parentA.record_id!,parentA.email,'parent',parentA.name,'PICKUP-STUDENT-B',['PICKUP-STUDENT-B']);
 const parentBToken=token(parentB.record_id!,parentB.email,'parent',parentB.name,'PICKUP-STUDENT-B',['PICKUP-STUDENT-B']);
 const studentAToken=token(studentA.record_id!,studentA.email,'student',studentA.name,'PICKUP-STUDENT-A');
 const studentBToken=token(studentB.record_id!,studentB.email,'student',studentB.name,'PICKUP-STUDENT-B');
 const adminToken=token(admin.record_id!,admin.email,'admin',admin.name);
 const inactiveAdminToken=token(inactiveAdmin.record_id!,inactiveAdmin.email,'admin',inactiveAdmin.name);
 const teacherToken=token('PICKUP-TEACHER','pickup-teacher@example.test','teacher','Pickup Teacher');

 const payload={student_id:'PICKUP-STUDENT-A',contact_name:'Trusted Uncle',relationship:'Uncle',phone:'0300 123 4567',note:'Can collect after school.'};
 assert.equal((await request('/parent/pickup-contacts',studentAToken,{method:'POST',body:payload})).status,403);
 assert.equal((await request('/parent/pickup-contacts',parentBToken,{method:'POST',body:payload})).status,403,'Parent must not add contacts for an unlinked child.');
 assert.equal((await request('/admin/pickup-contacts',inactiveAdminToken)).status,403);
 assert.equal((await request('/admin/pickup-contacts',teacherToken)).status,403);
 assert.equal((await request('/student/pickup-contacts',teacherToken)).status,403);
 assert.equal((await request('/parent/pickup-contacts',parentAToken,{method:'POST',body:{...payload,phone:'12345'}})).status,400);

 const created=await request('/parent/pickup-contacts',parentAToken,{method:'POST',body:payload});
 assert.equal(created.status,201,JSON.stringify(created.body));
 const contactId=created.body.contact.contact_id;
 assert.equal(created.body.contact.phone,'+923001234567','Local Pakistani mobile numbers must be stored in canonical international format.');
 assert.equal(created.body.contact.status,'Pending');
 assert.equal((await UserModel.findOne({record_id:parentA.record_id}).select('+authorization_revision').lean())?.authorization_revision,1,'Transactional parent actions must write the live parent record to serialize against concurrent unlink operations.');
 assert.equal((await request('/parent/pickup-contacts',parentAToken,{method:'POST',body:{...payload,phone:'+923001234567'}})).status,409,'The same mobile number must not bypass duplicate detection by switching between local and international formats.');
 const concurrentBody={...payload,contact_name:'Concurrent Pickup Person',phone:'03005550123'};
 const concurrentResults=await Promise.all([request('/parent/pickup-contacts',parentAToken,{method:'POST',body:concurrentBody}),request('/parent/pickup-contacts',parentAToken,{method:'POST',body:concurrentBody})]);
 assert.deepEqual(concurrentResults.map(x=>x.status).sort(),[201,409],'The unique index must serialize concurrent duplicate submissions.');
 const concurrentCreated=concurrentResults.find(x=>x.status===201)!;
 const concurrentRevoked=await request('/parent/pickup-contacts/'+concurrentCreated.body.contact.contact_id+'/revoke',parentAToken,{method:'PATCH',body:{}});
 assert.equal(concurrentRevoked.status,200);
 const parentLegacy=await request('/parent/pickup-contacts',parentAToken,{method:'POST',body:{...payload,student_id:'PICKUP-ADM-LEGACY',contact_name:'Legacy Child Pickup',phone:'+923001234568'}});
 assert.equal(parentLegacy.status,201,'Current parent links should resolve legacy children by admission number.');
 const parentHistory=await request('/student/pickup-contacts?page=1&limit=1',parentAToken);
 assert.equal(parentHistory.status,200);assert.equal(parentHistory.body.total,3);assert.equal(parentHistory.body.contacts.length,1);assert.ok(parentHistory.body.has_more);
 assert.match(parentHistory.cacheControl,/no-store/i);
 const parentBHistory=await request('/student/pickup-contacts',parentBToken);assert.equal(parentBHistory.status,200);assert.equal(parentBHistory.body.total,0,'A parent cannot see another parent’s submitted contacts.');
 const studentBeforeApproval=await request('/student/pickup-contacts',studentAToken);
 assert.equal(studentBeforeApproval.status,200);assert.equal(studentBeforeApproval.body.total,0,'Students must not see pending pickup contacts.');

 const adminQueue=await request('/admin/pickup-contacts?status=Pending&page=1&limit=1',adminToken);
 assert.equal(adminQueue.status,200);assert.equal(adminQueue.body.total,2);assert.equal(adminQueue.body.contacts.length,1);assert.ok(adminQueue.body.has_more);
 assert.equal(adminQueue.body.status_counts.Pending,2);
 const adminPageTwo=await request('/admin/pickup-contacts?status=Pending&page=2&limit=1',adminToken);
 assert.equal(adminPageTwo.body.contacts.length,1);assert.equal(adminPageTwo.body.has_more,false);
 assert.equal((await request('/admin/pickup-contacts?status=Invalid',adminToken)).status,400);
 assert.equal((await request('/admin/pickup-contacts?page=0',adminToken)).status,400);
 assert.equal((await request('/student/pickup-contacts?page=0',studentAToken)).status,400);

 const originalAuditCreate=(AuditLogModel as any).create;
 (AuditLogModel as any).create=async()=>{throw new Error('simulated pickup review audit failure');};
 try{
  const failedReview=await request('/admin/pickup-contacts/'+contactId+'/review',adminToken,{method:'PATCH',body:{status:'Approved'}});
  assert.equal(failedReview.status,500);
 }finally{(AuditLogModel as any).create=originalAuditCreate;}
 const unchanged=await StudentPickupContactModel.findOne({contact_id:contactId}).lean();
 assert.equal(unchanged?.status,'Pending','Audit failure must roll back pickup approval.');
 assert.equal((await request('/admin/pickup-contacts/'+contactId+'/review',inactiveAdminToken,{method:'PATCH',body:{status:'Approved'}})).status,403);
 assert.equal((await request('/admin/pickup-contacts/'+contactId+'/review',adminToken,{method:'PATCH',body:{status:'Rejected',review_note:' '}})).status,400);

 const approved=await request('/admin/pickup-contacts/'+contactId+'/review',adminToken,{method:'PATCH',body:{status:'Approved',review_note:'Verified by school office.'}});
 assert.equal(approved.status,200);assert.equal(approved.body.contact.status,'Approved');
 const studentApproved=await request('/student/pickup-contacts',studentAToken);
 assert.equal(studentApproved.body.total,1);assert.equal(studentApproved.body.contacts[0].contact_id,contactId);
 const revoke=await request('/parent/pickup-contacts/'+contactId+'/revoke',parentAToken,{method:'PATCH',body:{}});
 assert.equal(revoke.status,200);assert.equal(revoke.body.contact.status,'Revoked');
 assert.equal((await request('/student/pickup-contacts',studentAToken)).body.total,0);
 const reusedPhone=await request('/parent/pickup-contacts',parentAToken,{method:'POST',body:{...payload,contact_name:'New Trusted Person'}});
 assert.equal(reusedPhone.status,201,'Revoked history must release the phone for a new active request.');

 const parentBContact=await request('/parent/pickup-contacts',parentBToken,{method:'POST',body:{...payload,student_id:'PICKUP-STUDENT-B',contact_name:'Guardian Contact',phone:'03009998877'}});
 assert.equal(parentBContact.status,201);
 await StudentModel.updateOne({record_id:'PICKUP-STUDENT-B'},{$set:{academic_status:'Inactive'}});
 const inactiveStudentApproval=await request('/admin/pickup-contacts/'+parentBContact.body.contact.contact_id+'/review',adminToken,{method:'PATCH',body:{status:'Approved'}});
 assert.equal(inactiveStudentApproval.status,409,'An inactive student cannot receive a newly approved pickup contact.');
 assert.equal((await StudentPickupContactModel.findOne({contact_id:parentBContact.body.contact.contact_id}).lean())?.status,'Pending');
 await StudentModel.updateOne({record_id:'PICKUP-STUDENT-B'},{$set:{academic_status:'Active'}});
 const rejected=await request('/admin/pickup-contacts/'+parentLegacy.body.contact.contact_id+'/review',adminToken,{method:'PATCH',body:{status:'Rejected',review_note:'Please verify the contact phone number.'}});
 assert.equal(rejected.status,200);assert.equal(rejected.body.contact.status,'Rejected');

 const finalAdmin=await request('/admin/pickup-contacts?status=All',adminToken);
 assert.equal(finalAdmin.body.status_counts.Approved,0);
 assert.equal(finalAdmin.body.status_counts.Revoked,2);
 assert.equal(finalAdmin.body.status_counts.Rejected,1);
 assert.equal(finalAdmin.body.status_counts.Pending,2);
 const parentBRevokesOther=await request('/parent/pickup-contacts/'+reusedPhone.body.contact.contact_id+'/revoke',parentBToken,{method:'PATCH',body:{}});
 assert.equal(parentBRevokesOther.status,404,'A different parent cannot revoke another parent’s contact.');
 assert.ok(await AuditLogModel.countDocuments({target_type:'StudentPickupContact'})>=8);

 await UserModel.updateOne({record_id:parentA.record_id},{$set:{linked_id:'',linked_student_ids:[]}});
 await StudentModel.updateOne({record_id:'PICKUP-STUDENT-A'},{$unset:{parent_user_id:1}});
 assert.equal((await request('/parent/pickup-contacts',parentAToken,{method:'POST',body:payload})).status,403,'Parent access must stop after the live child link is removed.');
});
