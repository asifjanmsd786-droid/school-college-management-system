import React,{useCallback,useEffect,useRef,useState}from'react';
import{Check,RefreshCw,X,ChevronLeft,ChevronRight,History}from'lucide-react';
import{api}from'../services/api';
import type{AttendanceCorrectionRequest}from'../types';

const tone:Record<AttendanceCorrectionRequest['status'],string>={Pending:'bg-amber-50 text-amber-800',Approved:'bg-emerald-50 text-emerald-800',Rejected:'bg-rose-50 text-rose-800',Withdrawn:'bg-neutral-100 text-neutral-600'};
type Filter='All'|AttendanceCorrectionRequest['status'];
export const AdminAttendanceCorrections:React.FC=()=>{
 const[rows,setRows]=useState<AttendanceCorrectionRequest[]>([]),[filter,setFilter]=useState<Filter>('Pending');
 const[notes,setNotes]=useState<Record<string,string>>({}),[loading,setLoading]=useState(true),[actionId,setActionId]=useState<string|null>(null);
 const[auditRows,setAuditRows]=useState<Record<string,Array<{user_name:string;user_role:string;action:string;details:string;timestamp:string}>>>({}),[auditLoading,setAuditLoading]=useState<Record<string,boolean>>({}),[auditOpen,setAuditOpen]=useState<Record<string,boolean>>({});
 const[error,setError]=useState(''),[notice,setNotice]=useState('');
 const loadVersion=useRef(0);
 const[page,setPage]=useState(1),[pagination,setPagination]=useState({page:1,page_size:20,total:0,total_pages:0});
 const[counts,setCounts]=useState<Record<'Pending'|'Approved'|'Rejected'|'Withdrawn',number>>({Pending:0,Approved:0,Rejected:0,Withdrawn:0});
 const load=useCallback(async(targetPage:number=page)=>{
  const version=++loadVersion.current;
  setLoading(true);setError('');
  try{
   const r=await api.getAdminAttendanceCorrections({page:targetPage,page_size:20,status:filter});
   if(version===loadVersion.current){
    setRows(r.requests||[]);setPage(r.pagination?.page||targetPage);setPagination(r.pagination||{page:targetPage,page_size:20,total:0,total_pages:0});
    setCounts(r.counts||{Pending:0,Approved:0,Rejected:0,Withdrawn:0});
   }
  }catch(e:any){
   if(version===loadVersion.current)setError(e.message||'Unable to load correction queue.');
  }finally{
   if(version===loadVersion.current)setLoading(false);
  }
 },[page,filter]);
 useEffect(()=>{void load(page);return()=>{loadVersion.current+=1;};},[load,page]);
 const changeFilter=(next:Filter)=>{setFilter(next);setPage(1);};
 const review=async(row:AttendanceCorrectionRequest,status:'Approved'|'Rejected')=>{const note=(notes[row.request_id]||'').trim();if(status==='Rejected'&&note.length<3){setError('A reason of at least 3 characters is required when rejecting.');return;}setActionId(row.request_id);setError('');setNotice('');try{await api.reviewAttendanceCorrection(row.request_id,status,note);setAuditRows(p=>{const next={...p};delete next[row.request_id];return next;});setAuditOpen(p=>({...p,[row.request_id]:false}));setNotice(status==='Approved'?'Attendance record corrected successfully.':'Correction request rejected.');setPage(1);await load(1);}catch(e:any){setError(e.message||'Unable to review correction request.');}finally{setActionId(null);}};
 const toggleAudit=async(id:string)=>{const opening=!auditOpen[id];if(opening&&auditLoading[id])return;setAuditOpen(p=>({...p,[id]:opening}));if(opening&&!auditRows[id]){setAuditLoading(p=>({...p,[id]:true}));try{const result=await api.getAttendanceCorrectionAudit(id);setAuditRows(p=>({...p,[id]:result.entries||[]}));}catch(e:any){setError(e.message||'Unable to load audit history.');setAuditOpen(p=>({...p,[id]:false}));}finally{setAuditLoading(p=>({...p,[id]:false}));}}};
 const filters:Filter[]=['Pending','Approved','Rejected','Withdrawn','All'];
 return <section className="space-y-5">
  <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-bold text-neutral-900">Attendance Correction Review</h2><p className="mt-1 text-sm text-neutral-500">Verify parent/student requests. Approval updates the actual attendance record and creates an audit entry.</p></div><button type="button" onClick={()=>void load(page)} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm font-semibold"><RefreshCw className={'h-4 w-4 '+(loading?'animate-spin':'')}/>Refresh</button></div>
  {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}{notice&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>}
  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{(['Pending','Approved','Rejected','Withdrawn'] as const).map(s=><div key={s} className="rounded-xl border bg-white p-3"><p className="text-xs text-neutral-500">{s}</p><p className="text-2xl font-bold">{counts[s]||0}</p></div>)}</div>
  <div className="flex flex-wrap gap-2">{filters.map(s=><button type="button" key={s} onClick={()=>changeFilter(s)} className={'rounded-full px-3 py-1.5 text-sm font-semibold '+(filter===s?'bg-neutral-900 text-white':'border bg-white text-neutral-600')}>{s}</button>)}</div>
  {loading?<p className="py-8 text-center text-sm text-neutral-500">Loading correction requests...</p>:rows.length===0?<p className="rounded-xl border border-dashed bg-white p-8 text-center text-sm text-neutral-500">No requests in this status.</p>:<div className="space-y-3">{rows.map(row=><article key={row.request_id} className="rounded-xl border bg-white p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wide text-neutral-500">{row.date} · {row.class_name} {row.section}</p><h3 className="mt-1 font-bold text-neutral-900">{row.student_name}</h3><p className="mt-1 text-sm font-semibold">{row.current_status} → {row.requested_status}</p><p className="mt-2 text-sm text-neutral-700">{row.reason}</p><p className="mt-1 text-xs text-neutral-500">Submitted by {row.requested_by_name} ({row.requested_by_role})</p></div><span className={'rounded-full px-3 py-1 text-xs font-bold '+tone[row.status]}>{row.status}</span></div>{row.review_note&&<p className="mt-3 rounded-lg bg-neutral-50 p-3 text-sm text-neutral-600">Admin response: {row.review_note}</p>}
   <div className="mt-3"><button type="button" onClick={()=>void toggleAudit(row.request_id)} className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold text-neutral-700"><History className="h-4 w-4"/>{auditOpen[row.request_id]?'Hide audit history':'View audit history'}</button>
   {auditOpen[row.request_id]&&<div className="mt-2 rounded-lg bg-neutral-50 p-3">{auditLoading[row.request_id]?<p className="text-xs text-neutral-500">Loading audit history...</p>:!auditRows[row.request_id]?.length?<p className="text-xs text-neutral-500">No audit entries found.</p>:<ol className="space-y-3">{auditRows[row.request_id].map((entry,index)=><li key={entry.timestamp+'-'+index} className="border-l-2 border-neutral-300 pl-3"><p className="text-sm font-semibold text-neutral-800">{entry.action}</p><p className="text-xs text-neutral-600">{entry.user_name} · {entry.user_role}</p>{entry.details&&<p className="mt-1 text-xs text-neutral-600">{entry.details}</p>}<time className="mt-1 block text-xs text-neutral-500">{new Date(entry.timestamp).toLocaleString()}</time></li>)}</ol>}</div>}</div>
   {row.status==='Pending'&&<div className="mt-4 space-y-2"><label className="block text-xs font-semibold text-neutral-600">Admin note / rejection reason<textarea rows={2} maxLength={1000} value={notes[row.request_id]||''} onChange={e=>setNotes(p=>({...p,[row.request_id]:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm" placeholder="Optional approval note; required when rejecting"/></label><div className="flex flex-wrap gap-2"><button type="button" disabled={actionId!==null} onClick={()=>void review(row,'Approved')} className="inline-flex items-center gap-1 rounded-lg bg-emerald-800 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"><Check className="h-4 w-4"/>Approve &amp; update attendance</button><button type="button" disabled={actionId!==null} onClick={()=>void review(row,'Rejected')} className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-3 py-2 text-sm font-semibold text-rose-700 disabled:opacity-50"><X className="h-4 w-4"/>Reject</button></div></div>}
  </article>)}</div>}
  <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4"><p className="text-sm text-neutral-500">Showing {pagination.total===0?0:(page-1)*pagination.page_size+1}–{Math.min(page*pagination.page_size,pagination.total)} of {pagination.total} requests</p><div className="flex items-center gap-2"><button type="button" disabled={loading||page<=1} onClick={()=>setPage(p=>Math.max(1,p-1))} className="inline-flex items-center gap-1 rounded-lg border px-3 py-2 text-sm disabled:opacity-40"><ChevronLeft className="h-4 w-4"/>Previous</button><span className="text-sm text-neutral-600">Page {pagination.total_pages===0?0:page} of {pagination.total_pages}</span><button type="button" disabled={loading||page>=pagination.total_pages} onClick={()=>setPage(p=>p+1)} className="inline-flex items-center gap-1 rounded-lg border px-3 py-2 text-sm disabled:opacity-40">Next<ChevronRight className="h-4 w-4"/></button></div></div>
 </section>;
};
