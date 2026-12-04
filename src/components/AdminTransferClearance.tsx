import React,{useCallback,useEffect,useRef,useState}from'react';
import{CheckCircle2,ClipboardCheck,RefreshCw,XCircle}from'lucide-react';
import{api}from'../services/api';
import type{StudentTransferClearance,TransferClearanceDepartment,TransferClearanceItemStatus}from'../types';

const departments:TransferClearanceDepartment[]=['Library','Fees','Transport','Inventory','Academic','Documents'];
const statuses:StudentTransferClearance['status'][]=['Pending','InProgress','Cleared','Rejected','Withdrawn'];
const itemStatuses:TransferClearanceItemStatus[]=['Pending','Cleared','NotApplicable'];

export const AdminTransferClearance:React.FC=()=>{
 const[rows,setRows]=useState<StudentTransferClearance[]>([]);
 const[filter,setFilter]=useState<'All'|StudentTransferClearance['status']>('Pending');
 const[page,setPage]=useState(1),[total,setTotal]=useState(0),[hasMore,setHasMore]=useState(false);
 const[counts,setCounts]=useState<Record<string,number>>({});
 const[loading,setLoading]=useState(true),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const[drafts,setDrafts]=useState<Record<string,{status:TransferClearanceItemStatus;note:string}>>({});
 const[rejectingId,setRejectingId]=useState(''),[rejectReason,setRejectReason]=useState('');
 const version=useRef(0);
 const load=useCallback(async(targetPage:number=page)=>{
  const current=++version.current;setLoading(true);setError('');
  try{const result=await api.getAdminTransferClearance({page:targetPage,limit:20,status:filter});if(current===version.current){setRows(result.requests||[]);setDrafts(Object.fromEntries((result.requests||[]).flatMap(row=>row.checklist.map(item=>[row.request_id+':'+item.department,{status:item.status,note:item.note||''}]))));setPage(result.page||targetPage);setTotal(result.total||0);setHasMore(Boolean(result.has_more));setCounts(result.status_counts||{});}}
  catch(e:any){if(current===version.current)setError(e?.message||'Unable to load clearance requests.');}
  finally{if(current===version.current)setLoading(false);}
 },[page,filter]);
 useEffect(()=>{void load(page);return()=>{version.current+=1;};},[load,page]);
 const updateDraft=(id:string,department:TransferClearanceDepartment,patch:Partial<{status:TransferClearanceItemStatus;note:string}>)=>setDrafts(old=>({...old,[id+':'+department]:{status:old[id+':'+department]?.status||'Pending',note:old[id+':'+department]?.note||'',...patch}}));
 const saveItem=async(row:StudentTransferClearance,department:TransferClearanceDepartment)=>{
  const key=row.request_id+':'+department,draft=drafts[key]||{status:row.checklist.find(x=>x.department===department)?.status||'Pending',note:row.checklist.find(x=>x.department===department)?.note||''};
  setBusy(key);setError('');setNotice('');
  try{await api.updateTransferClearanceChecklist(row.request_id,{department,status:draft.status,note:draft.note});setNotice(department+' clearance updated.');await load(page);}
  catch(e:any){setError(e?.message||'Unable to update checklist.');}
  finally{setBusy('');}
 };
 const complete=async(row:StudentTransferClearance)=>{
  setBusy(row.request_id);setError('');setNotice('');
  try{const result=await api.completeTransferClearance(row.request_id);setNotice('Clearance '+(result.request.clearance_number||'')+' completed.');await load(page);}
  catch(e:any){setError(e?.message||'All departments must be cleared before completion.');}
  finally{setBusy('');}
 };
 const reject=async(id:string)=>{
  if(rejectReason.trim().length<3){setError('Enter a rejection reason of at least 3 characters.');return;}
  setBusy(id);setError('');setNotice('');
  try{await api.rejectTransferClearance(id,rejectReason.trim());setNotice('Clearance request rejected.');setRejectingId('');setRejectReason('');await load(page);}
  catch(e:any){setError(e?.message||'Unable to reject request.');}
  finally{setBusy('');}
 };
 const cards:('Pending'|'InProgress'|'Cleared'|'Rejected'|'Withdrawn')[]=['Pending','InProgress','Cleared','Rejected','Withdrawn'];
 return <section className="space-y-4">
  <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-bold text-neutral-900">Transfer / Withdrawal Clearance</h2><p className="text-sm text-neutral-500">Review department clearances before issuing the final clearance number</p></div><button type="button" onClick={()=>void load(page)} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm"><RefreshCw className={'h-4 w-4 '+(loading?'animate-spin':'')}/>Refresh</button></div>
  {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}{notice&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>}
  <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">{cards.map(status=><div key={status} className="rounded-xl border bg-white p-3"><p className="text-xs text-neutral-500">{status}</p><p className="text-2xl font-bold">{counts[status]||0}</p></div>)}</div>
  <div className="flex flex-wrap gap-2">{(['All',...statuses] as const).map(status=><button key={status} type="button" onClick={()=>{setPage(1);setFilter(status);}} className={'rounded-full border px-3 py-1.5 text-xs font-semibold '+(filter===status?'border-neutral-900 bg-neutral-900 text-white':'bg-white text-neutral-600')}>{status}</button>)}</div>
  {loading?<p className="py-8 text-center text-sm text-neutral-500">Loading clearance requests…</p>:rows.length===0?<p className="rounded-xl border border-dashed bg-white p-8 text-center text-sm text-neutral-500">No {filter==='All'?'':filter.toLowerCase()} clearance requests.</p>:<div className="space-y-4">{rows.map(row=>{
   const completeReady=row.checklist.length===departments.length&&row.checklist.every(item=>item.status==='Cleared'||item.status==='NotApplicable');
   return <article key={row.request_id} className="rounded-2xl border bg-white p-4 shadow-sm">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-wide text-neutral-500">{row.request_type} · {row.admission_no||row.student_id}</p><h3 className="mt-1 text-lg font-bold">{row.student_name}</h3><p className="text-sm text-neutral-600">{row.class_name} {row.section} · Submitted by {row.requested_by_name} ({row.requested_by_role})</p></div><span className="rounded-full bg-neutral-100 px-3 py-1 text-xs font-bold">{row.status}</span></div>
    <p className="mt-3 text-sm text-neutral-700">{row.reason}</p>{row.destination_school&&<p className="mt-1 text-sm text-neutral-600">Destination: {row.destination_school}</p>}
    {row.clearance_number&&<p className="mt-2 inline-flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm font-bold text-emerald-800"><CheckCircle2 className="h-4 w-4"/>Clearance No: {row.clearance_number}</p>}
    {row.rejection_reason&&<p className="mt-2 rounded-lg bg-rose-50 p-3 text-sm text-rose-700">Rejection reason: {row.rejection_reason}</p>}
    <div className="mt-4 space-y-2"><div className="flex items-center gap-2 text-sm font-bold"><ClipboardCheck className="h-4 w-4"/>Department checklist</div>{row.checklist.map(item=>{
      const key=row.request_id+':'+item.department,draft=drafts[key]||{status:item.status,note:item.note||''},editable=row.status==='Pending'||row.status==='InProgress';
      return <div key={item.department} className="grid gap-2 rounded-xl border p-3 md:grid-cols-[1fr_160px_1.5fr_auto] md:items-center"><div className="text-sm font-semibold">{item.department}</div><select aria-label={item.department+' clearance status'} disabled={!editable||busy===key} value={draft.status} onChange={e=>updateDraft(row.request_id,item.department,{status:e.target.value as TransferClearanceItemStatus})} className="rounded-lg border px-2 py-2 text-sm">{itemStatuses.map(s=><option key={s} value={s}>{s==='NotApplicable'?'Not Applicable':s}</option>)}</select><input aria-label={item.department+' note'} disabled={!editable||busy===key} value={draft.note} onChange={e=>updateDraft(row.request_id,item.department,{note:e.target.value})} maxLength={500} placeholder="Department note (optional)" className="rounded-lg border px-3 py-2 text-sm"/><button type="button" disabled={!editable||busy===key} onClick={()=>void saveItem(row,item.department)} className="rounded-lg border px-3 py-2 text-xs font-semibold disabled:opacity-40">{busy===key?'Saving…':'Save'}</button><p className="md:col-span-4 text-xs text-neutral-500">{item.updated_by_name?('Updated by '+item.updated_by_name+(item.updated_at?' · '+new Date(item.updated_at).toLocaleString():'')):'Not reviewed yet'}</p></div>;
    })}</div>
    {(row.status==='Pending'||row.status==='InProgress')&&<div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t pt-3"><button type="button" disabled={busy===row.request_id||!completeReady} onClick={()=>void complete(row)} className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"><CheckCircle2 className="h-4 w-4"/>Complete & issue clearance</button>{rejectingId===row.request_id?<div className="flex flex-1 flex-wrap gap-2"><input value={rejectReason} onChange={e=>setRejectReason(e.target.value)} maxLength={1000} placeholder="Reason for rejection" className="min-w-48 flex-1 rounded-lg border px-3 py-2 text-sm"/><button type="button" disabled={busy===row.request_id} onClick={()=>void reject(row.request_id)} className="rounded-lg bg-rose-700 px-3 py-2 text-xs font-semibold text-white">Confirm reject</button><button type="button" onClick={()=>{setRejectingId('');setRejectReason('');}} className="rounded-lg border px-3 py-2 text-xs">Cancel</button></div>:<button type="button" disabled={busy===row.request_id} onClick={()=>setRejectingId(row.request_id)} className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700"><XCircle className="h-4 w-4"/>Reject request</button>}</div>}
   </article>;
  })}</div>}
  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-white p-3"><p className="text-xs text-neutral-500">Showing {total===0?0:(page-1)*20+1}–{Math.min(page*20,total)} of {total} requests</p><div className="flex gap-2"><button type="button" disabled={loading||page<=1} onClick={()=>setPage(p=>p-1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Previous</button><button type="button" disabled={loading||!hasMore} onClick={()=>setPage(p=>p+1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Next</button></div></div>
 </section>;
};
