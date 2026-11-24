import React,{useCallback,useEffect,useRef,useState}from'react';
import{Calendar,RefreshCw}from'lucide-react';
import{api}from'../services/api';
import type{SchoolEvent,EventRSVP}from'../types';

export const AdminEventRSVPs:React.FC=()=>{
 const[events,setEvents]=useState<SchoolEvent[]>([]),[rows,setRows]=useState<EventRSVP[]>([]),[eventId,setEventId]=useState('');
 const[counts,setCounts]=useState<Record<string,number>>({Attending:0,NotAttending:0});
 const[loading,setLoading]=useState(true),[error,setError]=useState('');
 const loadVersion=useRef(0);
 const load=useCallback(async()=>{const version=++loadVersion.current;setLoading(true);setError('');try{const[e,r]=await Promise.all([api.getEvents(),api.getAdminEventRSVPs(eventId||undefined)]);if(version===loadVersion.current){setEvents(e||[]);setRows(r.rsvps||[]);setCounts(r.counts||{Attending:0,NotAttending:0});}}catch(e:any){if(version===loadVersion.current)setError(e.message||'Unable to load event RSVP report.');}finally{if(version===loadVersion.current)setLoading(false);}},[eventId]);
 useEffect(()=>{setRows([]);void load();return()=>{loadVersion.current+=1;};},[load]);
 const selected=events.find(e=>e.id===eventId);
 return <section className="space-y-5">
  <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="flex items-center gap-2 text-xl font-bold text-neutral-900"><Calendar className="h-5 w-5"/> Event Participation Report</h2><p className="mt-1 text-sm text-neutral-500">View student participation responses by event.</p></div><button type="button" onClick={()=>void load()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm font-semibold"><RefreshCw className={'h-4 w-4 '+(loading?'animate-spin':'')}/>Refresh</button></div>
  {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
  <label className="block max-w-xl text-sm font-medium">Filter by event<select value={eventId} onChange={e=>setEventId(e.target.value)} className="mt-1 w-full rounded-lg border p-2.5"><option value="">All events</option>{events.map(ev=><option key={ev.id} value={ev.id}>{ev.title} · {ev.date}</option>)}</select></label>
  {selected&&<div className="rounded-xl border bg-white p-4"><h3 className="font-bold text-neutral-900">{selected.title}</h3><p className="mt-1 text-sm text-neutral-500">{selected.date} · {selected.time} · {selected.location}</p></div>}
  <div className="grid grid-cols-2 gap-2"><div className="rounded-xl border bg-white p-3"><p className="text-xs text-neutral-500">Attending</p><p className="text-2xl font-bold">{counts.Attending||0}</p></div><div className="rounded-xl border bg-white p-3"><p className="text-xs text-neutral-500">Not attending</p><p className="text-2xl font-bold">{counts.NotAttending||0}</p></div></div>
  {loading?<p className="py-8 text-center text-sm text-neutral-500">Loading RSVP report...</p>:rows.length===0?<p className="rounded-xl border border-dashed bg-white p-8 text-center text-sm text-neutral-500">No responses for this event filter.</p>:<div className="overflow-x-auto rounded-xl border bg-white"><table className="w-full text-left text-sm"><thead className="bg-neutral-50 text-xs uppercase text-neutral-500"><tr><th className="p-3">Student</th><th className="p-3">Class</th><th className="p-3">Event</th><th className="p-3">Response</th><th className="p-3">Submitted by</th><th className="p-3">Note</th></tr></thead><tbody>{rows.map(row=><tr key={row.rsvp_id} className="border-t"><td className="p-3 font-medium">{row.student_name}</td><td className="p-3">{row.class_name} {row.section}</td><td className="p-3">{row.event_title}</td><td className="p-3">{row.response==='Attending'?'Attending':'Not attending'}</td><td className="p-3">{row.responded_by_name} ({row.responded_by_role})</td><td className="p-3">{row.note||'—'}</td></tr>)}</tbody></table></div>}
 </section>;
};
