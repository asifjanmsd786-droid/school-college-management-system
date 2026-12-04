import React,{useCallback,useEffect,useRef,useState}from'react';
import{Calendar,RefreshCw,Send,X}from'lucide-react';
import{api}from'../services/api';
import type{Student,AttendanceCorrectionRequest}from'../types';

type Props={students:Student[]};

// Keep the date picker aligned with the backend's Asia/Karachi school calendar.
// UTC-based toISOString() can show yesterday during the first five local hours.
const schoolToday=()=>{
 const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
 const values=Object.fromEntries(parts.map(part=>[part.type,part.value]));
 return values.year+'-'+values.month+'-'+values.day;
};
const minimumSchoolDate=(today:string)=>{
 const d=new Date(today+'T00:00:00Z');
 d.setUTCDate(d.getUTCDate()-14);
 return d.toISOString().slice(0,10);
};
const tone:Record<AttendanceCorrectionRequest['status'],string>={Pending:'bg-amber-50 text-amber-800',Approved:'bg-emerald-50 text-emerald-800',Rejected:'bg-rose-50 text-rose-800',Withdrawn:'bg-neutral-100 text-neutral-600'};
export const AttendanceCorrectionsPanel:React.FC<Props>=({students})=>{
 const today=schoolToday(),minDate=minimumSchoolDate(today);
 const[rows,setRows]=useState<AttendanceCorrectionRequest[]>([]);
 const[form,setForm]=useState({student_id:students[0]?.id||'',date:today,requested_status:'Present' as AttendanceCorrectionRequest['requested_status'],reason:''});
 const[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[actionId,setActionId]=useState<string|null>(null);
 const[page,setPage]=useState(1),[total,setTotal]=useState(0),[totalPages,setTotalPages]=useState(0);
 const[error,setError]=useState(''),[notice,setNotice]=useState('');
 const loadVersion=useRef(0);
 const load=useCallback(async(targetPage:number=1)=>{
  const version=++loadVersion.current;
  setLoading(true);setError('');
  try{
   const r=await api.getMyAttendanceCorrections({page:targetPage,page_size:20});
   if(version===loadVersion.current){setRows(r.requests||[]);setPage(r.pagination?.page||targetPage);setTotal(r.pagination?.total||0);setTotalPages(r.pagination?.total_pages||0);}
  }catch(e:any){
   if(version===loadVersion.current)setError(e.message||'Unable to load attendance correction requests.');
  }finally{
   if(version===loadVersion.current)setLoading(false);
  }
 },[]);
 const studentScopeKey=JSON.stringify(students.map(student=>student.id).sort());
 useEffect(()=>{
  setRows([]);
  setError('');
  if(!students.length){loadVersion.current+=1;setLoading(false);return;}
  setPage(1);void load(1);
  return()=>{loadVersion.current+=1;};
 },[load,studentScopeKey]);
 useEffect(()=>{
  const stillLinked=students.some(student=>student.id===form.student_id);
  if(stillLinked)return;
  setForm(p=>({...p,student_id:students[0]?.id||''}));
 },[students,form.student_id]);
 useEffect(()=>{if(form.date<minDate||form.date>today)setForm(p=>({...p,date:today}));},[form.date,minDate,today]);
 const visibleRows=rows.filter(row=>students.some(student=>student.id===row.student_id));
 const submit=async(e:React.FormEvent)=>{e.preventDefault();setSaving(true);setError('');setNotice('');try{await api.createAttendanceCorrection(form);setForm(p=>({...p,reason:''}));setNotice('Attendance correction request submitted for admin review.');setPage(1);await load(1);}catch(e:any){setError(e.message||'Unable to submit correction request.');}finally{setSaving(false);}};
 const cancel=async(row:AttendanceCorrectionRequest)=>{setActionId(row.request_id);setError('');setNotice('');try{await api.cancelAttendanceCorrection(row.request_id);setNotice('Pending correction request withdrawn.');await load(page);}catch(e:any){setError(e.message||'Unable to withdraw request.');}finally{setActionId(null);}};
 return <section className="space-y-5">
  <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="flex items-center gap-2 text-xl font-bold text-neutral-900"><Calendar className="h-5 w-5"/> Attendance Correction Requests</h2><p className="mt-1 text-sm text-neutral-500">Request a correction for your own attendance or a verified linked child's attendance. Admin approval is required.</p></div><button type="button" onClick={()=>void load(page)} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm font-semibold"><RefreshCw className={'h-4 w-4 '+(loading?'animate-spin':'')}/>Refresh</button></div>
  {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}{notice&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>}
  <form onSubmit={submit} className="grid gap-3 rounded-2xl border bg-white p-4 sm:grid-cols-2"><div className="sm:col-span-2"><h3 className="font-bold text-neutral-900">New correction request</h3><p className="mt-1 text-xs text-neutral-500">Requests are limited to the last 14 days. The attendance record changes only after admin approval.</p></div>
   <label className="text-sm font-medium">Student<select required value={form.student_id} onChange={e=>setForm(p=>({...p,student_id:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5"><option value="">Select student</option>{students.map(s=><option key={s.id} value={s.id}>{s.full_name} · {s.class_name} {s.section}</option>)}</select></label>
   <label className="text-sm font-medium">Attendance date<input required type="date" min={minDate} max={today} value={form.date} onChange={e=>setForm(p=>({...p,date:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5"/></label>
   <label className="text-sm font-medium">Requested status<select value={form.requested_status} onChange={e=>setForm(p=>({...p,requested_status:e.target.value as AttendanceCorrectionRequest['requested_status']}))} className="mt-1 w-full rounded-lg border p-2.5"><option>Present</option><option>Absent</option><option>Late</option><option>Leave</option></select></label>
   <label className="text-sm font-medium sm:col-span-2">Reason<textarea required minLength={10} maxLength={1200} rows={3} value={form.reason} onChange={e=>setForm(p=>({...p,reason:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5" placeholder="Explain why the attendance record needs correction."/></label>
   <div className="sm:col-span-2 flex justify-end"><button disabled={saving||!form.student_id||form.reason.trim().length<10} className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"><Send className="h-4 w-4"/>{saving?'Submitting...':'Submit request'}</button></div>
  </form>
  <div className="space-y-3"><h3 className="font-bold text-neutral-900">Request history</h3>{loading?<p className="text-sm text-neutral-500">Loading requests...</p>:visibleRows.length===0?<p className="rounded-xl border border-dashed bg-white p-6 text-center text-sm text-neutral-500">No attendance correction requests submitted.</p>:visibleRows.map(row=><article key={row.request_id} className="rounded-xl border bg-white p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wide text-neutral-500">{row.date} · {row.student_name}</p><h4 className="mt-1 font-bold text-neutral-900">{row.current_status} → {row.requested_status}</h4><p className="mt-1 text-sm text-neutral-700">{row.reason}</p></div><span className={'rounded-full px-3 py-1 text-xs font-bold '+tone[row.status]}>{row.status}</span></div>{row.review_note&&<p className="mt-3 rounded-lg bg-neutral-50 p-3 text-sm text-neutral-600">Admin response: {row.review_note}</p>}{row.status==='Pending'&&<div className="mt-3 flex justify-end"><button type="button" disabled={actionId===row.request_id} onClick={()=>void cancel(row)} className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-3 py-2 text-sm font-semibold text-rose-700 disabled:opacity-50"><X className="h-4 w-4"/>Withdraw</button></div>}</article>)}</div>
  <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4"><p className="text-sm text-neutral-500">Showing {total===0?0:(page-1)*20+1}–{Math.min(page*20,total)} of {total} requests</p><div className="flex items-center gap-2"><button type="button" disabled={loading||page<=1} onClick={()=>void load(page-1)} className="rounded-lg border px-3 py-2 text-sm disabled:opacity-40">Previous</button><span className="text-sm text-neutral-600">Page {totalPages===0?0:page} of {totalPages}</span><button type="button" disabled={loading||page>=totalPages} onClick={()=>void load(page+1)} className="rounded-lg border px-3 py-2 text-sm disabled:opacity-40">Next</button></div></div>
 </section>;
};
