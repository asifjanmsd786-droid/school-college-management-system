import React,{useCallback,useEffect,useRef,useState}from'react';
import{CalendarClock,RefreshCw,Users}from'lucide-react';
import{api}from'../services/api';

export const TeacherSubstitutions:React.FC=()=>{
 const[rows,setRows]=useState<any[]>([]);
 const[loading,setLoading]=useState(true);
 const[error,setError]=useState('');
 const[savingId,setSavingId]=useState('');
 const[page,setPage]=useState(1);
 const[total,setTotal]=useState(0);
 const[hasMore,setHasMore]=useState(false);
 const requestVersion=useRef(0);
 const load=useCallback(async(targetPage:number=1)=>{
  const version=++requestVersion.current;
  setLoading(true);setError('');
  try{
   const result=await api.getMyTeacherSubstitutions({page:targetPage,limit:20});
   if(version===requestVersion.current){setRows(result.substitutions||[]);setPage(result.page||targetPage);setTotal(result.total||0);setHasMore(Boolean(result.has_more));}
  }catch(e:any){if(version===requestVersion.current)setError(e?.message||'Unable to load your substitute schedule.');}
  finally{if(version===requestVersion.current)setLoading(false);}
 },[]);
 const act=async(id:string,action:'acknowledge'|'complete')=>{
  setSavingId(id);setError('');
  try{
   if(action==='acknowledge')await api.acknowledgeMyTeacherSubstitution(id);
   else await api.completeMyTeacherSubstitution(id);
   await load(page);
  }catch(e:any){setError(e?.message||'Unable to update coverage status.');}
  finally{setSavingId('');}
 };
 useEffect(()=>{void load(1);return()=>{requestVersion.current+=1;};},[load]);
 return <section className="space-y-4">
  <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-bold">Substitute & Class Coverage</h2><p className="text-sm text-neutral-500">Classes assigned to you as a substitute and your own periods covered by another teacher</p></div><button onClick={()=>void load(page)} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm"><RefreshCw className={'h-4 w-4 '+(loading?'animate-spin':'')}/>Refresh</button></div>
  {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
  {loading?<p className="py-8 text-center text-sm text-neutral-500">Loading your coverage schedule…</p>:rows.length===0?<div className="rounded-xl border bg-white p-8 text-center text-sm text-neutral-500">No substitute coverage assignments found.</div>:<div className="grid gap-3">{rows.map(r=><article key={r.substitution_id} className="rounded-xl border bg-white p-4">
   <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold">{r.class_name}-{r.section} · {r.subject}</p><span className="rounded-full bg-neutral-100 px-2 py-1 text-xs">{r.status}</span></div>
   <p className="mt-2 text-sm text-neutral-600"><CalendarClock className="mr-1 inline h-4 w-4"/>{r.date_key} · {r.day} · {r.start_time}–{r.end_time}</p>
   <p className="mt-1 text-sm text-neutral-600"><Users className="mr-1 inline h-4 w-4"/>Original teacher: {r.original_teacher_name} · Substitute: {r.substitute_teacher_name}</p>
   <p className="mt-2 text-xs text-neutral-500">{r.reason}</p>{r.notes&&<p className="mt-1 text-xs text-neutral-500">{r.notes}</p>}
   {r.viewer_role==='substitute'&&r.status==='Scheduled'&&<button type="button" disabled={savingId===r.substitution_id} onClick={()=>void act(r.substitution_id,'acknowledge')} className="mt-3 rounded-lg bg-neutral-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">{savingId===r.substitution_id?'Saving…':'Acknowledge cover'}</button>}
   {r.viewer_role==='substitute'&&r.status==='Acknowledged'&&<button type="button" disabled={savingId===r.substitution_id} onClick={()=>void act(r.substitution_id,'complete')} className="mt-3 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">{savingId===r.substitution_id?'Saving…':'Mark period completed'}</button>}
  </article>)}</div>}
  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-white p-3"><p className="text-xs text-neutral-500">Showing {total===0?0:(page-1)*20+1}–{Math.min(page*20,total)} of {total} assignments</p><div className="flex gap-2"><button type="button" disabled={loading||page<=1} onClick={()=>void load(page-1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Previous</button><button type="button" disabled={loading||!hasMore} onClick={()=>void load(page+1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Next</button></div></div>
 </section>;
};
