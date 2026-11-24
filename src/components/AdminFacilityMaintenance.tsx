import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { RefreshCw, PlusCircle, Search, Wrench, CheckCircle2 } from 'lucide-react';
import { api } from '../services/api';
import type { FacilityMaintenanceRequest } from '../types';

const fmt=(value?:string)=>value?new Intl.DateTimeFormat('en-PK',{timeZone:'Asia/Karachi',dateStyle:'medium',timeStyle:'short'}).format(new Date(value)):'—';
const statusClass=(status:FacilityMaintenanceRequest['status'])=>status==='Open'?'bg-amber-50 text-amber-800':status==='InProgress'?'bg-blue-50 text-blue-800':status==='Completed'?'bg-emerald-50 text-emerald-800':'bg-neutral-100 text-neutral-600';

export const AdminFacilityMaintenance:React.FC=()=>{
  const {user}=useAuth();
  const [rows,setRows]=useState<FacilityMaintenanceRequest[]>([]);
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [actionId,setActionId]=useState<string|null>(null);
  const [query,setQuery]=useState('');
  const [filter,setFilter]=useState<'All'|FacilityMaintenanceRequest['status']>('All');
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [form,setForm]=useState({title:'',category:'Electrical',location:'',description:'',priority:'Medium' as FacilityMaintenanceRequest['priority'],assigned_to:''});
  const loadVersion=useRef(0);
  const createLock=useRef(false);
  const actionLock=useRef(false);
  const load=useCallback(async()=>{
    const version=++loadVersion.current;setLoading(true);setError('');
    try{const result=await api.getFacilityMaintenanceRequests();if(version===loadVersion.current)setRows(result.requests||[]);}
    catch(e:any){if(version===loadVersion.current)setError(e.message||'Unable to load maintenance requests.');}
    finally{if(version===loadVersion.current)setLoading(false);}
  },[user?.id]);
  useEffect(()=>{setRows([]);void load();return()=>{loadVersion.current+=1;};},[load]);
  const visible=useMemo(()=>rows.filter(row=>(filter==='All'||row.status===filter)&&[row.title,row.category,row.location,row.description,row.assigned_to,row.reported_by].join(' ').toLowerCase().includes(query.toLowerCase())),[rows,filter,query]);
  const submit=async(event:React.FormEvent)=>{
    event.preventDefault();if(createLock.current||actionLock.current)return;createLock.current=true;setSaving(true);setError('');setNotice('');
    try{await api.createFacilityMaintenanceRequest(form);setForm({title:'',category:'Electrical',location:'',description:'',priority:'Medium',assigned_to:''});setNotice('Maintenance request created.');await load();}
    catch(e:any){setError(e.message||'Unable to create maintenance request.');}
    finally{createLock.current=false;setSaving(false);}
  };
  const update=async(row:FacilityMaintenanceRequest,status:FacilityMaintenanceRequest['status'])=>{
    if(actionLock.current||createLock.current)return;
    actionLock.current=true;
    const resolution_note=status==='Completed'?window.prompt('Enter the work completed / resolution note:')||'':'';
    if(status==='Completed'&&resolution_note.trim().length<3){setError('A resolution note is required before completing the request.');actionLock.current=false;return;}
    const assigned_to=status==='InProgress'?window.prompt('Assign this task to:',row.assigned_to||'')??row.assigned_to:row.assigned_to;
    setActionId(row.request_id);setError('');setNotice('');
    try{await api.updateFacilityMaintenanceRequest(row.request_id,{status,assigned_to,resolution_note});setNotice('Maintenance request updated.');await load();}
    catch(e:any){setError(e.message||'Unable to update maintenance request.');}
    finally{actionLock.current=false;setActionId(null);}
  };
  return <section className="space-y-5">
    <header><h2 className="text-xl font-bold text-neutral-900">Facility Maintenance</h2><p className="mt-1 text-sm text-neutral-500">Log repairs, prioritize facility issues, assign work and track completion.</p></header>
    {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
    {notice&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>}
    <form onSubmit={submit} className="grid gap-3 rounded-xl border bg-white p-4 sm:grid-cols-2 lg:grid-cols-3">
      <label className="text-xs font-semibold text-neutral-600">Issue title *<input required minLength={3} maxLength={140} value={form.title} onChange={e=>setForm(p=>({...p,title:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label>
      <label className="text-xs font-semibold text-neutral-600">Category *<select value={form.category} onChange={e=>setForm(p=>({...p,category:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm"><option>Electrical</option><option>Plumbing</option><option>Furniture</option><option>Building / Civil</option><option>Cleaning</option><option>IT / Equipment</option><option>Safety</option><option>Other</option></select></label>
      <label className="text-xs font-semibold text-neutral-600">Location *<input required minLength={2} maxLength={120} placeholder="e.g. Room 4, science lab" value={form.location} onChange={e=>setForm(p=>({...p,location:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label>
      <label className="text-xs font-semibold text-neutral-600">Priority<select value={form.priority} onChange={e=>setForm(p=>({...p,priority:e.target.value as FacilityMaintenanceRequest['priority']}))} className="mt-1 w-full rounded-lg border p-2 text-sm"><option>Low</option><option>Medium</option><option>High</option><option>Urgent</option></select></label>
      <label className="text-xs font-semibold text-neutral-600">Assigned to (optional)<input maxLength={120} value={form.assigned_to} onChange={e=>setForm(p=>({...p,assigned_to:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label>
      <label className="text-xs font-semibold text-neutral-600 sm:col-span-2 lg:col-span-3">Issue description *<textarea required minLength={10} maxLength={1500} rows={3} value={form.description} onChange={e=>setForm(p=>({...p,description:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label>
      <div className="sm:col-span-2 lg:col-span-3"><button disabled={saving||actionId!==null} className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"><PlusCircle className="h-4 w-4"/>{saving?'Saving…':'Create Maintenance Request'}</button></div>
    </form>
    <div className="flex flex-wrap items-center gap-3">
      <div className="relative min-w-56 flex-1"><Search className="absolute left-3 top-2.5 h-4 w-4 text-neutral-400"/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search issue, category or location" className="w-full rounded-lg border bg-white py-2 pl-9 pr-3 text-sm"/></div>
      <select value={filter} onChange={e=>setFilter(e.target.value as typeof filter)} className="rounded-lg border bg-white px-3 py-2 text-sm"><option value="All">All statuses</option><option value="Open">Open</option><option value="InProgress">In progress</option><option value="Completed">Completed</option><option value="Cancelled">Cancelled</option></select>
      <button type="button" onClick={()=>void load()} disabled={loading||saving||actionId!==null} className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm font-semibold"><RefreshCw className={'h-4 w-4 '+(loading?'animate-spin':'')}/>Refresh</button>
    </div>
    {loading?<p className="py-8 text-center text-sm text-neutral-500">Loading maintenance requests…</p>:visible.length===0?<p className="rounded-xl border border-dashed bg-white p-8 text-center text-sm text-neutral-500">No maintenance requests found.</p>:<div className="overflow-x-auto rounded-xl border bg-white"><table className="min-w-full text-left text-sm"><thead className="bg-neutral-50 text-xs uppercase text-neutral-500"><tr><th className="p-3">Issue</th><th className="p-3">Location</th><th className="p-3">Priority</th><th className="p-3">Assigned to</th><th className="p-3">Reported</th><th className="p-3">Status</th><th className="p-3">Action</th></tr></thead><tbody className="divide-y">{visible.map(row=><tr key={row.request_id}><td className="p-3"><strong>{row.title}</strong><div className="text-xs text-neutral-500">{row.category} · {row.description}</div>{row.resolution_note&&<div className="mt-1 text-xs text-emerald-700">Resolution: {row.resolution_note}</div>}</td><td className="p-3">{row.location}</td><td className="p-3"><span className={'rounded-full px-2 py-1 text-xs font-semibold '+(row.priority==='Urgent'?'bg-rose-50 text-rose-800':row.priority==='High'?'bg-orange-50 text-orange-800':'bg-neutral-100 text-neutral-700')}>{row.priority}</span></td><td className="p-3">{row.assigned_to||'Unassigned'}</td><td className="p-3 text-xs">{fmt(row.created_at)}<div className="text-neutral-500">by {row.reported_by}</div></td><td className="p-3"><span className={'rounded-full px-2 py-1 text-xs font-semibold '+statusClass(row.status)}>{row.status==='InProgress'?'In progress':row.status}</span></td><td className="p-3">{row.status==='Open'?<div className="flex gap-1"><button disabled={actionId!==null} onClick={()=>void update(row,'InProgress')} className="rounded-lg border px-2.5 py-1.5 text-xs font-semibold disabled:opacity-50">Start work</button><button disabled={actionId!==null} onClick={()=>void update(row,'Cancelled')} className="rounded-lg border px-2.5 py-1.5 text-xs font-semibold disabled:opacity-50">Cancel</button></div>:row.status==='InProgress'?<div className="flex gap-1"><button disabled={actionId!==null} onClick={()=>void update(row,'Completed')} className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold disabled:opacity-50"><CheckCircle2 className="h-3.5 w-3.5"/>Complete</button><button disabled={actionId!==null} onClick={()=>void update(row,'Cancelled')} className="rounded-lg border px-2.5 py-1.5 text-xs font-semibold disabled:opacity-50">Cancel</button></div>:'—'}</td></tr>)}</tbody></table></div>}
    <p className="text-xs text-neutral-500"><Wrench className="mr-1 inline h-3.5 w-3.5"/>Only administrators can create and manage facility maintenance records.</p>
  </section>;
};
