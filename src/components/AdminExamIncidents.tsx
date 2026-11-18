import React,{useEffect,useMemo,useState} from 'react';
import {AlertTriangle,RefreshCw,Send,ClipboardList} from 'lucide-react';
import {api} from '../services/api';
import type {ExamIncident,ExamIncidentCategory,ExamIncidentSeverity,ExamSeatingPlan,ExamIncidentStatus} from '../types';

const categories:ExamIncidentCategory[]=['Malpractice','DisruptiveBehaviour','UnauthorizedMaterial','Safety','Medical','Other'];
const severities:ExamIncidentSeverity[]=['Low','Medium','High','Critical'];
const statusLabels:Record<ExamIncidentStatus,string>={Open:'Open',UnderReview:'Under review',Resolved:'Resolved',Dismissed:'Dismissed'};
const field='mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm';
export const AdminExamIncidents:React.FC=()=>{
 const [plans,setPlans]=useState<ExamSeatingPlan[]>([]);
 const [incidents,setIncidents]=useState<ExamIncident[]>([]);
 const [planId,setPlanId]=useState('');
 const [category,setCategory]=useState<ExamIncidentCategory>('Malpractice');
 const [severity,setSeverity]=useState<ExamIncidentSeverity>('Medium');
 const [title,setTitle]=useState('');
 const [description,setDescription]=useState('');
 const [studentId,setStudentId]=useState('');
 const [action,setAction]=useState('');
 const [reviewForms,setReviewForms]=useState<Record<string,{status:'UnderReview'|'Resolved'|'Dismissed';action_taken:string;resolution_note:string}>>({});
 const [filter,setFilter]=useState<'All'|'Open'|'UnderReview'|'Resolved'|'Dismissed'>('All');
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const selectedPlan=plans.find(p=>p.plan_id===planId);
 const load=async()=>{
  setLoading(true);setError('');
  try{const [p,i]=await Promise.all([api.getExamSeatingPlans(),api.getExamIncidents()]);setPlans(p.plans||[]);setIncidents(i.incidents||[]);}
  catch(e:any){setError(e?.message||'Unable to load exam incidents.');}
  finally{setLoading(false);}
 };
 useEffect(()=>{void load();},[]);
 const visible=useMemo(()=>incidents.filter(x=>filter==='All'||x.status===filter),[incidents,filter]);
 const create=async(e:React.FormEvent)=>{
  e.preventDefault();if(!selectedPlan)return;
  setBusy(true);setError('');setNotice('');
  try{await api.createExamIncident({plan_id:planId,category,severity,title:title.trim(),description:description.trim(),involved_student_id:studentId||undefined,action_taken:action.trim()||undefined});setTitle('');setDescription('');setStudentId('');setAction('');setNotice('Incident report submitted.');await load();}
  catch(e:any){setError(e?.message||'Unable to submit incident report.');}
  finally{setBusy(false);}
 };
 const review=async(id:string)=>{
  const f=reviewForms[id];if(!f)return;
  if(f.status==='Resolved'&&f.resolution_note.trim().length<5){setError('Resolution note kam az kam 5 characters ka hona chahiye.');return;}
  setBusy(true);setError('');setNotice('');
  try{await api.reviewExamIncident(id,{status:f.status,action_taken:f.action_taken.trim()||undefined,resolution_note:f.resolution_note.trim()||undefined});setNotice('Incident review updated.');await load();}
  catch(e:any){setError(e?.message||'Unable to update incident review.');}
  finally{setBusy(false);}
 };
 const updateReview=(id:string,key:'status'|'action_taken'|'resolution_note',value:string)=>{
  setReviewForms(old=>({...old,[id]:{status:old[id]?.status||'UnderReview',action_taken:old[id]?.action_taken??incidents.find(x=>x.incident_id===id)?.action_taken??'',resolution_note:old[id]?.resolution_note??incidents.find(x=>x.incident_id===id)?.resolution_note??'', [key]:value} as any}));
 };
 return <div className="space-y-6">
  <header className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-2xl font-bold text-neutral-900">Exam Incident & Malpractice Reports</h2><p className="text-sm text-neutral-500">Report exam incidents against a saved seating plan and record the admin review outcome.</p></div><button type="button" onClick={()=>void load()} className="inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-sm"><RefreshCw size={16}/>Refresh</button></header>
  {error&&<p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}{notice&&<p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>}
  <form onSubmit={create} className="space-y-4 rounded-2xl border bg-white p-4 sm:p-5">
   <div className="flex items-center gap-2"><AlertTriangle className="text-amber-600" size={19}/><h3 className="font-semibold">Report a new incident</h3></div>
   <div className="grid gap-3 sm:grid-cols-2">
    <label className="text-sm font-medium sm:col-span-2">Exam seating plan<select required className={field} value={planId} onChange={e=>{setPlanId(e.target.value);setStudentId('');}}><option value="">Select exam / room</option>{plans.map(p=><option key={p.plan_id} value={p.plan_id}>{p.exam_title} · {p.exam_date} · {p.session} · {p.room} · {p.class_name} {p.section}</option>)}</select></label>
    <label className="text-sm font-medium">Incident category<select className={field} value={category} onChange={e=>setCategory(e.target.value as ExamIncidentCategory)}>{categories.map(x=><option key={x} value={x}>{x.replace(/([A-Z])/g,' $1').trim()}</option>)}</select></label>
    <label className="text-sm font-medium">Severity<select className={field} value={severity} onChange={e=>setSeverity(e.target.value as ExamIncidentSeverity)}>{severities.map(x=><option key={x}>{x}</option>)}</select></label>
    <label className="text-sm font-medium sm:col-span-2">Incident title<input required minLength={4} maxLength={120} className={field} value={title} onChange={e=>setTitle(e.target.value)} placeholder="Brief, factual incident title"/></label>
    <label className="text-sm font-medium sm:col-span-2">Description<textarea required minLength={10} maxLength={3000} rows={3} className={field} value={description} onChange={e=>setDescription(e.target.value)} placeholder="Record what happened, when, and any relevant details."/></label>
    <label className="text-sm font-medium">Involved student (optional)<select className={field} value={studentId} onChange={e=>setStudentId(e.target.value)} disabled={!selectedPlan}><option value="">Not linked to a specific student</option>{selectedPlan?.seats.map(s=><option key={s.student_id} value={s.student_id}>{s.student_name} · Roll {s.roll_no} · Seat {s.seat_number}</option>)}</select></label>
    <label className="text-sm font-medium">Immediate action taken (optional)<input maxLength={1500} className={field} value={action} onChange={e=>setAction(e.target.value)} placeholder="e.g. material collected, supervisor notified"/></label>
   </div>
   <button disabled={busy||!selectedPlan} className="inline-flex items-center gap-2 rounded-xl bg-neutral-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"><Send size={16}/>{busy?'Submitting…':'Submit incident report'}</button>
   {!plans.length&&!loading&&<p className="text-xs text-amber-700">No seating plans found. Create an exam seating plan first.</p>}
  </form>
  <section className="space-y-3">
   <div className="flex flex-wrap items-center justify-between gap-2"><div className="flex items-center gap-2"><ClipboardList size={18}/><h3 className="font-semibold">Incident register ({visible.length})</h3></div><select aria-label="Filter incidents by status" className="rounded-lg border bg-white px-3 py-2 text-sm" value={filter} onChange={e=>setFilter(e.target.value as any)}>{['All','Open','UnderReview','Resolved','Dismissed'].map(x=><option key={x} value={x}>{x==='All'?'All statuses':statusLabels[x as ExamIncidentStatus]}</option>)}</select></div>
   {loading?<p className="rounded-xl border bg-white p-4 text-sm text-neutral-500">Loading incident register…</p>:visible.length===0?<p className="rounded-xl border bg-white p-6 text-center text-sm text-neutral-500">No incidents found for this filter.</p>:visible.map(item=>{
    const f=reviewForms[item.incident_id]||{status:item.status==='Open'?'UnderReview':item.status as 'UnderReview'|'Resolved'|'Dismissed',action_taken:item.action_taken||'',resolution_note:item.resolution_note||''};
    const closed=item.status==='Resolved'||item.status==='Dismissed';
    return <article key={item.incident_id} className="space-y-3 rounded-2xl border bg-white p-4">
     <div className="flex flex-wrap items-start justify-between gap-2"><div><div className="flex flex-wrap items-center gap-2"><h4 className="font-semibold">{item.title}</h4><span className="rounded-full bg-neutral-100 px-2 py-1 text-xs">{statusLabels[item.status]}</span><span className={'rounded-full px-2 py-1 text-xs '+(item.severity==='Critical'||item.severity==='High'?'bg-red-50 text-red-700':'bg-amber-50 text-amber-800')}>{item.severity}</span></div><p className="mt-1 text-xs text-neutral-500">{item.exam_title} · {item.exam_date} · {item.session} · {item.room} · {item.class_name} {item.section}</p></div><span className="text-xs text-neutral-500">{item.category}</span></div>
     <p className="whitespace-pre-wrap text-sm text-neutral-700">{item.description}</p>
     <div className="grid gap-1 text-xs text-neutral-500 sm:grid-cols-2"><span>Student: {item.involved_student_name||'Not specified'}</span><span>Reported by: {item.reported_by_name}</span>{item.action_taken&&<span className="sm:col-span-2">Action taken: {item.action_taken}</span>}{item.resolution_note&&<span className="sm:col-span-2">Resolution: {item.resolution_note}</span>}</div>
     {!closed&&<div className="grid gap-2 rounded-xl bg-neutral-50 p-3 sm:grid-cols-2"><label className="text-xs font-semibold">Review status<select className={field} value={f.status} onChange={e=>updateReview(item.incident_id,'status',e.target.value)}>{(['UnderReview','Resolved','Dismissed'] as const).map(x=><option key={x} value={x}>{statusLabels[x]}</option>)}</select></label><label className="text-xs font-semibold">Action taken<input maxLength={1500} className={field} value={f.action_taken} onChange={e=>updateReview(item.incident_id,'action_taken',e.target.value)}/></label><label className="text-xs font-semibold sm:col-span-2">Resolution note {f.status==='Resolved'?'(required)':'(optional)'}<textarea rows={2} maxLength={1500} className={field} value={f.resolution_note} onChange={e=>updateReview(item.incident_id,'resolution_note',e.target.value)}/></label><div className="sm:col-span-2"><button type="button" disabled={busy} onClick={()=>void review(item.incident_id)} className="rounded-xl bg-neutral-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy?'Saving…':'Save review'}</button></div></div>}
    </article>;
   })}
  </section>
 </div>;
};
