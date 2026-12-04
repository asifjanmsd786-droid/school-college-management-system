import React,{useCallback,useEffect,useRef,useState}from'react';
import{FileCheck2,RefreshCw,Send,Undo2}from'lucide-react';
import{api}from'../services/api';
import type{Student,StudentTransferClearance}from'../types';

interface Props{students:Student[];}
const statusTone:Record<string,string>={Pending:'bg-amber-50 text-amber-800',InProgress:'bg-blue-50 text-blue-800',Cleared:'bg-emerald-50 text-emerald-800',Rejected:'bg-rose-50 text-rose-800',Withdrawn:'bg-neutral-100 text-neutral-600'};
export const StudentTransferClearancePanel:React.FC<Props>=({students})=>{
 const[rows,setRows]=useState<StudentTransferClearance[]>([]);
 const[studentId,setStudentId]=useState(students[0]?.id||'');
 const[requestType,setRequestType]=useState<'Transfer'|'Withdrawal'>('Transfer');
 const[reason,setReason]=useState('');
 const[destination,setDestination]=useState('');
 const[page,setPage]=useState(1),[total,setTotal]=useState(0),[hasMore,setHasMore]=useState(false);
 const[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[actionId,setActionId]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const version=useRef(0);
 const studentScopeKey=JSON.stringify(students.map(s=>s.id).sort());
 const load=useCallback(async(targetPage:number=1)=>{
  const current=++version.current;setLoading(true);setError('');
  try{const result=await api.getMyTransferClearanceRequests({page:targetPage,limit:20});if(current===version.current){setRows(result.requests||[]);setPage(result.page||targetPage);setTotal(result.total||0);setHasMore(Boolean(result.has_more));}}
  catch(e:any){if(current===version.current)setError(e?.message||'Unable to load clearance requests.');}
  finally{if(current===version.current)setLoading(false);}
 },[]);
 useEffect(()=>{setRows([]);setPage(1);setTotal(0);setHasMore(false);if(!students.length){version.current+=1;setLoading(false);setStudentId('');return;}setStudentId(current=>students.some(s=>s.id===current)?current:students[0].id);void load(1);return()=>{version.current+=1;};},[load,studentScopeKey]);
 const submit=async(e:React.FormEvent)=>{
  e.preventDefault();if(!studentId||reason.trim().length<10){setError('Select a student and enter a reason of at least 10 characters.');return;}
  setSaving(true);setError('');setNotice('');
  try{await api.createTransferClearanceRequest({student_id:studentId,request_type:requestType,reason:reason.trim(),destination_school:requestType==='Transfer'?destination.trim():''});setReason('');setDestination('');setNotice('Your clearance request has been submitted. You can follow each department’s progress below.');await load(1);}
  catch(e:any){setError(e?.message||'Unable to submit clearance request.');}
  finally{setSaving(false);}
 };
 const withdraw=async(row:StudentTransferClearance)=>{
  if(!window.confirm('Withdraw this pending '+row.request_type.toLowerCase()+' clearance request?'))return;
  setActionId(row.request_id);setError('');setNotice('');
  try{await api.withdrawTransferClearanceRequest(row.request_id);setNotice('Clearance request withdrawn.');await load(page);}
  catch(e:any){setError(e?.message||'Unable to withdraw request.');}
  finally{setActionId('');}
 };
 return <section className="space-y-4">
  <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-bold">Transfer / Withdrawal Clearance</h2><p className="text-sm text-neutral-500">Submit a request and track department clearance progress</p></div><button type="button" onClick={()=>void load(page)} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm"><RefreshCw className={'h-4 w-4 '+(loading?'animate-spin':'')}/>Refresh</button></div>
  {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}{notice&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>}
  {students.length===0?<p className="rounded-xl border border-dashed bg-white p-8 text-center text-sm text-neutral-500">No active student profile is linked to this account.</p>:<form onSubmit={submit} className="space-y-3 rounded-2xl border bg-white p-4 shadow-sm">
   <div><h3 className="font-bold">New clearance request</h3><p className="text-xs text-neutral-500">One active transfer or withdrawal request is allowed per student at a time.</p></div>
   <div className="grid gap-3 sm:grid-cols-2"><label className="space-y-1 text-sm"><span className="font-semibold">Student</span><select required value={studentId} onChange={e=>setStudentId(e.target.value)} className="w-full rounded-lg border px-3 py-2">{students.map(s=><option key={s.id} value={s.id}>{s.full_name} · {s.class_name} {s.section}</option>)}</select></label><label className="space-y-1 text-sm"><span className="font-semibold">Request type</span><select value={requestType} onChange={e=>setRequestType(e.target.value as 'Transfer'|'Withdrawal')} className="w-full rounded-lg border px-3 py-2"><option value="Transfer">Transfer to another school</option><option value="Withdrawal">Student withdrawal</option></select></label></div>
   {requestType==='Transfer'&&<label className="block space-y-1 text-sm"><span className="font-semibold">Destination school (optional)</span><input value={destination} onChange={e=>setDestination(e.target.value)} maxLength={200} placeholder="Name of receiving school" className="w-full rounded-lg border px-3 py-2"/></label>}
   <label className="block space-y-1 text-sm"><span className="font-semibold">Reason</span><textarea required minLength={10} maxLength={1000} rows={3} value={reason} onChange={e=>setReason(e.target.value)} placeholder="Explain why transfer or withdrawal clearance is needed…" className="w-full rounded-lg border px-3 py-2"/></label>
   <button type="submit" disabled={saving||!studentId||reason.trim().length<10} className="inline-flex items-center gap-2 rounded-lg bg-neutral-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"><Send className="h-4 w-4"/>{saving?'Submitting…':'Submit clearance request'}</button>
  </form>}
  <div className="rounded-xl border bg-blue-50 p-3 text-xs text-blue-900">Final clearance is issued only after Library, Fees, Transport, Inventory, Academic and Documents are marked Cleared or Not Applicable. This workflow records clearance; it does not automatically change the student’s enrollment status or edit fee balances.</div>
  {loading?<p className="py-8 text-center text-sm text-neutral-500">Loading your clearance history…</p>:rows.length===0?<p className="rounded-xl border border-dashed bg-white p-8 text-center text-sm text-neutral-500">No transfer or withdrawal requests yet.</p>:<div className="space-y-3">{rows.map(row=><article key={row.request_id} className="rounded-2xl border bg-white p-4 shadow-sm">
   <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="text-xs font-bold uppercase tracking-wide text-neutral-500">{row.request_type} · {row.admission_no||row.student_id}</p><h3 className="font-bold">{row.student_name}</h3><p className="text-sm text-neutral-600">{row.class_name} {row.section}</p></div><span className={'rounded-full px-3 py-1 text-xs font-bold '+(statusTone[row.status]||'bg-neutral-100')}>{row.status}</span></div>
   <p className="mt-2 text-sm text-neutral-700">{row.reason}</p>{row.destination_school&&<p className="mt-1 text-xs text-neutral-500">Destination: {row.destination_school}</p>}
   {row.clearance_number&&<p className="mt-3 inline-flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm font-bold text-emerald-800"><FileCheck2 className="h-4 w-4"/>Clearance No: {row.clearance_number}</p>}
   {row.rejection_reason&&<p className="mt-2 rounded-lg bg-rose-50 p-3 text-sm text-rose-700">School response: {row.rejection_reason}</p>}
   <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">{row.checklist.map(item=><div key={item.department} className="rounded-lg border p-2"><p className="text-xs font-semibold">{item.department}</p><p className={'mt-1 text-xs '+(item.status==='Cleared'?'text-emerald-700':item.status==='NotApplicable'?'text-neutral-500':'text-amber-700')}>{item.status==='NotApplicable'?'Not Applicable':item.status}</p>{item.note&&<p className="mt-1 text-xs text-neutral-500">{item.note}</p>}</div>)}</div>
   {row.status==='Pending'&&<div className="mt-3 flex justify-end"><button type="button" disabled={actionId===row.request_id} onClick={()=>void withdraw(row)} className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 disabled:opacity-40"><Undo2 className="h-4 w-4"/>Withdraw pending request</button></div>}
  </article>)}</div>}
  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-white p-3"><p className="text-xs text-neutral-500">Showing {total===0?0:(page-1)*20+1}–{Math.min(page*20,total)} of {total} requests</p><div className="flex gap-2"><button type="button" disabled={loading||page<=1} onClick={()=>void load(page-1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Previous</button><button type="button" disabled={loading||!hasMore} onClick={()=>void load(page+1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Next</button></div></div>
 </section>;
};
