import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { Award, ShieldAlert, RefreshCw } from 'lucide-react';
import { api } from '../services/api';
import type { StudentBehaviorRecord } from '../types';

export const StudentBehaviorPanel: React.FC = () => {
  const {user}=useAuth();
  const [rows,setRows]=useState<StudentBehaviorRecord[]>([]);
  const [page,setPage]=useState(1);
  const [total,setTotal]=useState(0);
  const [hasMore,setHasMore]=useState(false);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const loadVersion=useRef(0);
  const load=useCallback(async(targetPage:number=1)=>{const version=++loadVersion.current;setLoading(true);setError('');try{const result=await api.getMyBehaviorRecords({page:targetPage,limit:20});if(version===loadVersion.current){setRows(result.records||[]);setPage(result.page||targetPage);setTotal(result.total||0);setHasMore(Boolean(result.has_more));}}catch(e:any){if(version===loadVersion.current)setError(e.message||'Unable to load student records.');}finally{if(version===loadVersion.current)setLoading(false);}},[user?.id]);
  useEffect(()=>{setRows([]);setPage(1);setTotal(0);setHasMore(false);void load(1);return()=>{loadVersion.current+=1;};},[load]);
  return <section className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="flex items-center gap-2 text-xl font-bold text-neutral-900"><Award className="h-5 w-5"/> Merit &amp; Conduct Record</h2><p className="mt-1 text-sm text-neutral-500">Only records reviewed and approved by school administration are shown here.</p></div><button type="button" onClick={()=>void load(page)} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm font-semibold"><RefreshCw className={'h-4 w-4 '+(loading?'animate-spin':'')}/>Refresh</button></div>
    {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
    {loading?<p className="py-8 text-center text-sm text-neutral-500">Loading approved records...</p>:rows.length===0?<p className="rounded-xl border border-dashed bg-white p-8 text-center text-sm text-neutral-500">No approved merit or conduct records are available.</p>:<div className="space-y-3">{rows.map(row=><article key={row.record_id} className="rounded-xl border bg-white p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wide text-neutral-500">{row.category} · {row.record_type}</p><h3 className="mt-1 font-bold text-neutral-900">{row.title}</h3><p className="text-xs text-neutral-500">{row.class_name} {row.section} · {row.record_date} · Recorded by {row.teacher_name||row.created_by_name}</p></div><span className={'rounded-full px-3 py-1 text-xs font-bold '+(row.category==='Merit'?'bg-emerald-50 text-emerald-800':'bg-amber-50 text-amber-800')}>{row.category}</span></div><p className="mt-3 whitespace-pre-wrap text-sm text-neutral-700">{row.description}</p></article>)}</div>}
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-white p-3"><p className="text-xs text-neutral-500">Showing {total===0?0:(page-1)*20+1}–{Math.min(page*20,total)} of {total} records</p><div className="flex gap-2"><button type="button" disabled={loading||page<=1} onClick={()=>void load(page-1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Previous</button><button type="button" disabled={loading||!hasMore} onClick={()=>void load(page+1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Next</button></div></div>
  </section>;
};
