import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { RefreshCw, UserPlus, LogOut, Search } from 'lucide-react';
import { api } from '../services/api';
import type { SchoolVisitor, Student } from '../types';

const fmt=(value?:string)=>value?new Intl.DateTimeFormat('en-PK',{timeZone:'Asia/Karachi',dateStyle:'medium',timeStyle:'short'}).format(new Date(value)):'—';
export const AdminSchoolVisitors: React.FC<{ students: Student[] }> = ({ students }) => {
  const {user}=useAuth();
  const [rows, setRows] = useState<SchoolVisitor[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [checkoutId,setCheckoutId]=useState<string|null>(null);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [form, setForm] = useState({ visitor_name: '', phone: '', purpose: '', person_to_visit: '', student_id: '', vehicle_number: '', remarks: '' });
  const loadVersion=useRef(0);
  const load=useCallback(async()=>{
    const version=++loadVersion.current;setLoading(true);setError('');
    try{const result=await api.getSchoolVisitors();if(version===loadVersion.current)setRows(result.visitors||[]);}
    catch(e:any){if(version===loadVersion.current)setError(e.message||'Unable to load visitor log.');}
    finally{if(version===loadVersion.current)setLoading(false);}
  },[user?.id]);
  useEffect(()=>{setRows([]);void load();return()=>{loadVersion.current+=1;};},[load]);
  const visible = useMemo(() => rows.filter(row => [row.visitor_name, row.phone, row.purpose, row.person_to_visit, row.student_name].join(' ').toLowerCase().includes(query.toLowerCase())), [rows, query]);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setSaving(true); setError(''); setNotice('');
    try { await api.checkInSchoolVisitor({ ...form, student_id: form.student_id || undefined }); setForm({ visitor_name: '', phone: '', purpose: '', person_to_visit: '', student_id: '', vehicle_number: '', remarks: '' }); setNotice('Visitor checked in successfully.'); await load(); }
    catch (e: any) { setError(e.message || 'Unable to check in visitor.'); }
    finally { setSaving(false); }
  };
  const checkout = async (id: string) => {
    if(checkoutId)return;setCheckoutId(id);setError('');setNotice('');
    try{await api.checkOutSchoolVisitor(id);setNotice('Visitor checked out.');await load();}
    catch(e:any){setError(e.message||'Unable to check out visitor.');}
    finally{setCheckoutId(null);}
  };
  return <section className="space-y-5">
    <header><h2 className="text-xl font-bold text-neutral-900">School Visitor Management</h2><p className="mt-1 text-sm text-neutral-500">Register visitors, record check-in and check-out times, and review the visitor log.</p></header>
    {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
    {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>}
    <form onSubmit={submit} className="grid gap-3 rounded-xl border bg-white p-4 sm:grid-cols-2 lg:grid-cols-3">
      <label className="text-xs font-semibold text-neutral-600">Visitor name *<input required minLength={2} maxLength={120} value={form.visitor_name} onChange={e=>setForm(p=>({...p,visitor_name:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label>
      <label className="text-xs font-semibold text-neutral-600">Phone number *<input required minLength={7} maxLength={30} value={form.phone} onChange={e=>setForm(p=>({...p,phone:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label>
      <label className="text-xs font-semibold text-neutral-600">Purpose of visit *<input required minLength={3} maxLength={500} value={form.purpose} onChange={e=>setForm(p=>({...p,purpose:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label>
      <label className="text-xs font-semibold text-neutral-600">Person to visit *<input required minLength={2} maxLength={120} value={form.person_to_visit} onChange={e=>setForm(p=>({...p,person_to_visit:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label>
      <label className="text-xs font-semibold text-neutral-600">Related student (optional)<select value={form.student_id} onChange={e=>setForm(p=>({...p,student_id:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm"><option value="">No student linked</option>{students.filter(student=>student.academic_status==="Active").map(student=><option key={student.id} value={student.id}>{student.full_name} · {student.class_name} {student.section}</option>)}</select></label>
      <label className="text-xs font-semibold text-neutral-600">Vehicle number (optional)<input maxLength={30} value={form.vehicle_number} onChange={e=>setForm(p=>({...p,vehicle_number:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label>
      <label className="text-xs font-semibold text-neutral-600 sm:col-span-2 lg:col-span-3">Remarks (optional)<input maxLength={500} value={form.remarks} onChange={e=>setForm(p=>({...p,remarks:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label>
      <div className="sm:col-span-2 lg:col-span-3"><button disabled={saving||checkoutId!==null} className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"><UserPlus className="h-4 w-4"/>{saving?'Saving…':'Register & Check In'}</button></div>
    </form>
    <div className="flex flex-wrap items-center justify-between gap-3"><div className="relative min-w-56 flex-1"><Search className="absolute left-3 top-2.5 h-4 w-4 text-neutral-400"/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search visitor, phone or purpose" className="w-full rounded-lg border bg-white py-2 pl-9 pr-3 text-sm"/></div><button type="button" onClick={()=>void load()} disabled={loading||saving||checkoutId!==null} className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm font-semibold"><RefreshCw className={'h-4 w-4 '+(loading?'animate-spin':'')}/>Refresh</button></div>
    {loading ? <p className="py-8 text-center text-sm text-neutral-500">Loading visitor log…</p> : visible.length===0 ? <p className="rounded-xl border border-dashed bg-white p-8 text-center text-sm text-neutral-500">No visitor records found.</p> : <div className="overflow-x-auto rounded-xl border bg-white"><table className="min-w-full text-left text-sm"><thead className="bg-neutral-50 text-xs uppercase text-neutral-500"><tr><th className="p-3">Visitor</th><th className="p-3">Visit details</th><th className="p-3">Check-in</th><th className="p-3">Check-out</th><th className="p-3">Status</th><th className="p-3">Action</th></tr></thead><tbody className="divide-y">{visible.map(row=><tr key={row.visitor_id}><td className="p-3"><strong>{row.visitor_name}</strong><div className="text-xs text-neutral-500">{row.phone}</div></td><td className="p-3">{row.purpose}<div className="text-xs text-neutral-500">To: {row.person_to_visit}{row.student_name?' · Student: '+row.student_name:''}</div>{row.vehicle_number&&<div className="text-xs text-neutral-500">Vehicle: {row.vehicle_number}</div>}</td><td className="p-3 text-xs">{fmt(row.check_in_at)}</td><td className="p-3 text-xs">{fmt(row.check_out_at)}</td><td className="p-3"><span className={'rounded-full px-2 py-1 text-xs font-semibold '+(row.status==='CheckedIn'?'bg-amber-50 text-amber-800':'bg-neutral-100 text-neutral-600')}>{row.status==='CheckedIn'?'On campus':'Checked out'}</span></td><td className="p-3">{row.status==='CheckedIn'?<button type="button" onClick={()=>void checkout(row.visitor_id)} disabled={checkoutId!==null} className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold"><LogOut className="h-3.5 w-3.5"/>Check out</button>:'—'}</td></tr>)}</tbody></table></div>}
  </section>;
};
