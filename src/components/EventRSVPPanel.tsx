import React,{useCallback,useEffect,useMemo,useRef,useState}from'react';
import{useAuth}from'../context/AuthContext';
import{Calendar,RefreshCw,Send}from'lucide-react';
import{api}from'../services/api';
import type{SchoolEvent,Student,EventRSVP}from'../types';

type Props={students:Student[]};
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const tone:Record<EventRSVP['response'],string>={Attending:'bg-emerald-50 text-emerald-800',NotAttending:'bg-neutral-100 text-neutral-700'};
export const EventRSVPPanel:React.FC<Props>=({students})=>{
 const{user}=useAuth();
 const[events,setEvents]=useState<SchoolEvent[]>([]),[rows,setRows]=useState<EventRSVP[]>([]);
 const[form,setForm]=useState({student_id:students[0]?.id||'',event_id:'',response:'Attending' as EventRSVP['response'],note:''});
 const[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const availableEvents=useMemo(()=>events.filter(e=>e.status!=='Completed'&&e.date>=today()),[events]);
 const loadVersion=useRef(0);
 const load=useCallback(async()=>{const version=++loadVersion.current;setLoading(true);setError('');try{const[e,r]=await Promise.all([api.getEvents(),api.getMyEventRSVPs()]);if(version===loadVersion.current){setEvents(e||[]);setRows(r.rsvps||[]);}}catch(e:any){if(version===loadVersion.current)setError(e.message||'Unable to load school events.');}finally{if(version===loadVersion.current)setLoading(false);}},[user?.id]);
 const studentScopeKey=JSON.stringify(students.map(student=>student.id).sort());
 useEffect(()=>{setRows([]);setEvents([]);void load();return()=>{loadVersion.current+=1;};},[load,studentScopeKey]);
 useEffect(()=>{if(students.some(student=>student.id===form.student_id))return;setForm(p=>({...p,student_id:students[0]?.id||''}));},[students,form.student_id]);
 const visibleRows=rows.filter(row=>students.some(student=>student.id===row.student_id));
 useEffect(()=>{if(!form.event_id&&availableEvents[0]?.id)setForm(p=>({...p,event_id:availableEvents[0].id}));},[availableEvents,form.event_id]);
 const submit=async(e:React.FormEvent)=>{e.preventDefault();setSaving(true);setError('');setNotice('');try{await api.saveEventRSVP(form);setNotice('Your event response has been saved. You can update it until the event starts.');await load();}catch(e:any){setError(e.message||'Unable to save RSVP.');}finally{setSaving(false);}};
 return <section className="space-y-5">
  <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="flex items-center gap-2 text-xl font-bold text-neutral-900"><Calendar className="h-5 w-5"/> School Event RSVP</h2><p className="mt-1 text-sm text-neutral-500">Confirm whether your child or you will attend upcoming school events.</p></div><button type="button" onClick={()=>void load()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm font-semibold"><RefreshCw className={'h-4 w-4 '+(loading?'animate-spin':'')}/>Refresh</button></div>
  {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}{notice&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>}
  <form onSubmit={submit} className="grid gap-3 rounded-2xl border bg-white p-4 sm:grid-cols-2"><div className="sm:col-span-2"><h3 className="font-bold text-neutral-900">Event response</h3><p className="mt-1 text-xs text-neutral-500">You can change your response until the event date. One RSVP is kept per student and event.</p></div>
   <label className="text-sm font-medium">Student<select required value={form.student_id} onChange={e=>setForm(p=>({...p,student_id:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5"><option value="">Select student</option>{students.map(s=><option key={s.id} value={s.id}>{s.full_name} · {s.class_name} {s.section}</option>)}</select></label>
   <label className="text-sm font-medium">Upcoming event<select required value={form.event_id} onChange={e=>setForm(p=>({...p,event_id:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5"><option value="">Select event</option>{availableEvents.map(ev=><option key={ev.id} value={ev.id}>{ev.title} · {ev.date}</option>)}</select></label>
   <label className="text-sm font-medium">Response<select value={form.response} onChange={e=>setForm(p=>({...p,response:e.target.value as EventRSVP['response']}))} className="mt-1 w-full rounded-lg border p-2.5"><option value="Attending">Attending</option><option value="NotAttending">Not attending</option></select></label>
   <label className="text-sm font-medium">Optional note<input maxLength={500} value={form.note} onChange={e=>setForm(p=>({...p,note:e.target.value}))} className="mt-1 w-full rounded-lg border p-2.5" placeholder="Any note for event organizers"/></label>
   <div className="sm:col-span-2 flex justify-end"><button disabled={saving||!form.student_id||!form.event_id} className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"><Send className="h-4 w-4"/>{saving?'Saving...':'Save event response'}</button></div>
  </form>
  <div className="space-y-3"><h3 className="font-bold text-neutral-900">Your event responses</h3>{loading?<p className="text-sm text-neutral-500">Loading RSVP history...</p>:visibleRows.length===0?<p className="rounded-xl border border-dashed bg-white p-6 text-center text-sm text-neutral-500">No event responses submitted yet.</p>:visibleRows.map(row=><article key={row.rsvp_id} className="rounded-xl border bg-white p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wide text-neutral-500">{row.event_date} · {row.student_name}</p><h4 className="mt-1 font-bold text-neutral-900">{row.event_title}</h4><p className="mt-1 text-sm text-neutral-600">{row.event_location}</p>{row.note&&<p className="mt-2 text-sm text-neutral-600">{row.note}</p>}</div><span className={'rounded-full px-3 py-1 text-xs font-bold '+tone[row.response]}>{row.response==='NotAttending'?'Not attending':'Attending'}</span></div></article>)}</div>
 </section>;
};
