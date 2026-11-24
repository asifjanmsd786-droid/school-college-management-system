import React,{useCallback,useEffect,useRef,useState}from'react';
import{useAuth}from'../context/AuthContext';
import{MessageSquare,RefreshCw,Send}from'lucide-react';
import{api}from'../services/api';
import type{Student,StudentFeedback}from'../types';

type Props={students:Student[]};
const statusTone:Record<StudentFeedback['status'],string>={Submitted:'bg-sky-50 text-sky-800',UnderReview:'bg-amber-50 text-amber-800',Resolved:'bg-emerald-50 text-emerald-800',Dismissed:'bg-neutral-100 text-neutral-600'};
export const StudentFeedbackPanel:React.FC<Props>=({students})=>{
 const{user}=useAuth();
 const[rows,setRows]=useState<StudentFeedback[]>([]),[studentId,setStudentId]=useState(students[0]?.id||''),[category,setCategory]=useState<StudentFeedback['category']>('Academic'),[subject,setSubject]=useState(''),[message,setMessage]=useState('');
 const[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const loadVersion=useRef(0);
 const load=useCallback(async()=>{const version=++loadVersion.current;setLoading(true);setError('');try{const r=await api.getMyStudentFeedback();if(version===loadVersion.current)setRows(r.feedback||[]);}catch(e:any){if(version===loadVersion.current)setError(e.message||'Unable to load feedback.');}finally{if(version===loadVersion.current)setLoading(false);}},[user?.id]);
 const studentScopeKey=JSON.stringify(students.map(student=>student.id).sort());
 useEffect(()=>{setRows([]);setError('');if(!students.length){loadVersion.current+=1;setLoading(false);return;}void load();return()=>{loadVersion.current+=1;};},[load,studentScopeKey]);
 useEffect(()=>{if(students.some(student=>student.id===studentId))return;setStudentId(students[0]?.id||'');},[students,studentId]);
 const visibleRows=rows.filter(row=>students.some(student=>student.id===row.student_id));
 const submit=async(e:React.FormEvent)=>{e.preventDefault();setSaving(true);setError('');setNotice('');try{await api.submitStudentFeedback({student_id:studentId,category,subject,message});setSubject('');setMessage('');setNotice('Your feedback has been submitted to the school administration.');await load();}catch(e:any){setError(e.message||'Unable to submit feedback.');}finally{setSaving(false);}};
 return <section className="space-y-5">
  <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="flex items-center gap-2 text-xl font-bold text-neutral-900"><MessageSquare className="h-5 w-5"/> Feedback &amp; Complaints</h2><p className="mt-1 text-sm text-neutral-500">Share a concern, suggestion or complaint with the school administration.</p></div><button type="button" onClick={()=>void load()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm font-semibold"><RefreshCw className={'h-4 w-4 '+(loading?'animate-spin':'')}/>Refresh</button></div>
  {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}{notice&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>}
  <form onSubmit={submit} className="grid gap-3 rounded-2xl border bg-white p-4 sm:grid-cols-2"><div className="sm:col-span-2"><h3 className="font-bold">Submit feedback</h3><p className="mt-1 text-xs text-neutral-500">Please do not include passwords or other sensitive account credentials.</p></div>
   <label className="text-sm font-medium">Student<select required value={studentId} onChange={e=>setStudentId(e.target.value)} className="mt-1 w-full rounded-lg border p-2.5"><option value="">Select student</option>{students.map(s=><option key={s.id} value={s.id}>{s.full_name} · {s.class_name} {s.section}</option>)}</select></label>
   <label className="text-sm font-medium">Category<select value={category} onChange={e=>setCategory(e.target.value as StudentFeedback['category'])} className="mt-1 w-full rounded-lg border p-2.5">{['Academic','Facilities','Transport','Safety','Staff','Other'].map(v=><option key={v}>{v}</option>)}</select></label>
   <label className="text-sm font-medium sm:col-span-2">Subject<input required minLength={4} maxLength={120} value={subject} onChange={e=>setSubject(e.target.value)} className="mt-1 w-full rounded-lg border p-2.5"/></label>
   <label className="text-sm font-medium sm:col-span-2">Details<textarea required minLength={10} maxLength={3000} rows={4} value={message} onChange={e=>setMessage(e.target.value)} className="mt-1 w-full rounded-lg border p-2.5" placeholder="Describe your feedback or concern."/></label>
   <div className="sm:col-span-2 flex justify-end"><button disabled={saving||!studentId||subject.trim().length<4||message.trim().length<10} className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"><Send className="h-4 w-4"/>{saving?'Submitting...':'Submit feedback'}</button></div>
  </form>
  <div className="space-y-3"><h3 className="font-bold">Your submissions</h3>{loading?<p className="text-sm text-neutral-500">Loading...</p>:visibleRows.length===0?<p className="rounded-xl border border-dashed bg-white p-6 text-center text-sm text-neutral-500">No feedback submitted yet.</p>:visibleRows.map(row=><article key={row.feedback_id} className="rounded-xl border bg-white p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wide text-neutral-500">{row.category} · {row.student_name}</p><h4 className="mt-1 font-bold">{row.subject}</h4><p className="mt-2 whitespace-pre-wrap text-sm text-neutral-700">{row.message}</p></div><span className={'rounded-full px-3 py-1 text-xs font-bold '+statusTone[row.status]}>{row.status}</span></div>{row.admin_response&&<p className="mt-3 rounded-lg bg-neutral-50 p-3 text-sm text-neutral-700"><strong>School response:</strong> {row.admin_response}</p>}</article>)}</div>
 </section>;
};
