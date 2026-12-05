import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, RefreshCw, X, FileText } from 'lucide-react';
import { api } from '../services/api';
import type { StudentDocumentRequest } from '../types';

const nextActions: Record<StudentDocumentRequest['status'], StudentDocumentRequest['status'][]> = {
  Pending: ['Approved', 'Rejected'], Approved: ['Ready', 'Rejected'], Ready: ['Issued', 'Rejected'], Rejected: [], Issued: [], Cancelled: [],
};

export const AdminDocumentRequests: React.FC = () => {
  const [rows,setRows]=useState<StudentDocumentRequest[]>([]);
  const [filter,setFilter]=useState<'All'|StudentDocumentRequest['status']>('Pending');
  const [page,setPage]=useState(1);
  const [total,setTotal]=useState(0);
  const [hasMore,setHasMore]=useState(false);
  const [statusCounts,setStatusCounts]=useState<Record<string,number>>({});
  const [notes,setNotes]=useState<Record<string,string>>({});
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState<string|null>(null);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const loadVersion=useRef(0);
  const load=useCallback(async()=>{const version=++loadVersion.current;setLoading(true);setError('');try{const r=await api.getAdminDocumentRequests({page,limit:20,status:filter});if(version===loadVersion.current){setRows(r.requests||[]);setTotal(r.total||0);setHasMore(Boolean(r.has_more));setStatusCounts(r.status_counts||{});}}catch(e:any){if(version===loadVersion.current)setError(e.message||'Unable to load requests.');}finally{if(version===loadVersion.current)setLoading(false);}},[page,filter]);
  useEffect(()=>{void load();return()=>{loadVersion.current+=1;};},[load]);
  const update=async(row:StudentDocumentRequest,status:StudentDocumentRequest['status'])=>{const note=(notes[row.request_id]||'').trim();if(status==='Rejected'&&note.length<3){setError('Rejection reason must contain at least 3 characters.');return;}setSaving(row.request_id);setError('');setNotice('');try{await api.updateAdminDocumentRequest(row.request_id,status,note);setNotice(row.document_type+' request updated to '+status+'.');await load();}catch(e:any){setError(e.message||'Unable to update request.');}finally{setSaving(null);}};
  const visible=rows;
  const counts=statusCounts;
  return <section className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="flex items-center gap-2 text-xl font-bold text-neutral-900"><FileText className="h-5 w-5"/> Student Document Requests</h2><p className="mt-1 text-sm text-neutral-500">Review certificate requests and track approval through issuance.</p></div><button onClick={()=>void load()} className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm font-semibold"><RefreshCw className="h-4 w-4"/>Refresh</button></div>
    {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}{notice&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>}
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">{(['Pending','Approved','Ready','Issued','Rejected','Cancelled'] as const).map(s=><div key={s} className="rounded-xl border bg-white p-3"><p className="text-xs text-neutral-500">{s}</p><p className="text-2xl font-bold">{counts[s]||0}</p></div>)}</div>
    <div className="flex flex-wrap gap-2">{(['Pending','Approved','Ready','Issued','Rejected','Cancelled','All'] as const).map(s=><button key={s} onClick={()=>{setPage(1);setFilter(s);}} className={'rounded-full px-3 py-1.5 text-sm font-semibold '+(filter===s?'bg-neutral-900 text-white':'border bg-white text-neutral-600')}>{s}</button>)}</div>
    {loading?<p className="py-8 text-center text-sm text-neutral-500">Loading requests...</p>:visible.length===0?<p className="rounded-xl border border-dashed bg-white p-8 text-center text-sm text-neutral-500">No {filter.toLowerCase()} document requests.</p>:<div className="space-y-3">{visible.map(row=><article key={row.request_id} className="rounded-xl border bg-white p-4 shadow-sm"><div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-bold text-neutral-900">{row.document_type}</h3><p className="text-sm text-neutral-600">{row.student_name} · {row.class_name} {row.section}</p><p className="mt-1 text-xs text-neutral-500">Requested by {row.requested_by_name} ({row.requested_by_role}) · {row.copies} copies</p><p className="mt-2 text-sm text-neutral-700">Purpose: {row.purpose}</p><p className="mt-1 text-xs text-neutral-400">Submitted {row.created_at ? new Date(row.created_at).toLocaleString() : 'date unavailable'}</p>{row.status==='Cancelled'&&<p className="mt-1 text-xs text-neutral-500">Cancelled by {row.cancelled_by_name||'Requester'} · {row.cancelled_at ? new Date(row.cancelled_at).toLocaleString() : 'date unavailable'}</p>}</div><span className="rounded-full bg-neutral-100 px-3 py-1 text-xs font-bold">{row.status}</span></div>
      {row.admin_note&&<p className="mt-3 rounded-lg bg-neutral-50 p-3 text-sm text-neutral-600">Previous note: {row.admin_note}</p>}
      {nextActions[row.status].length>0&&<div className="mt-4 space-y-2"><label className="block text-xs font-semibold text-neutral-600">Admin note / rejection reason<textarea value={notes[row.request_id]||''} onChange={e=>setNotes(p=>({...p,[row.request_id]:e.target.value}))} maxLength={1000} rows={2} className="mt-1 w-full rounded-lg border p-2 text-sm" placeholder="Optional note; required when rejecting"/></label><div className="flex flex-wrap gap-2">{nextActions[row.status].map(status=><button key={status} disabled={saving!==null} onClick={()=>void update(row,status)} className={'inline-flex items-center gap-1 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50 '+(status==='Rejected'?'border border-rose-200 text-rose-700':'bg-emerald-800 text-white')}>{status==='Rejected'?<X className="h-4 w-4"/>:<Check className="h-4 w-4"/>}{saving===row.request_id?'Saving...':status}</button>)}</div></div>}
    </article>)}</div>}
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-white p-3"><p className="text-xs text-neutral-500">Showing {total===0?0:(page-1)*20+1}–{Math.min(page*20,total)} of {total} requests</p><div className="flex gap-2"><button type="button" disabled={loading||page<=1} onClick={()=>setPage(p=>p-1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Previous</button><button type="button" disabled={loading||!hasMore} onClick={()=>setPage(p=>p+1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Next</button></div></div>
  </section>;
};
