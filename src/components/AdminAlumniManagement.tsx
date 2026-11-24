import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { RefreshCw, Search, UserPlus, Save, X } from 'lucide-react';
import { api } from '../services/api';
import type { AlumniRecord } from '../types';

const emptyForm = { full_name: '', graduation_year: new Date().getFullYear(), last_class: '', contact_email: '', contact_phone: '', current_occupation: '', achievements: '', notes: '', contact_consent: false };
export const AdminAlumniManagement: React.FC = () => {
  const {user}=useAuth();
  const [rows, setRows] = useState<AlumniRecord[]>([]);
  const [search, setSearch] = useState('');
  const [form, setForm] = useState(emptyForm);
  const [editing, setEditing] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [actionId,setActionId]=useState<string|null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const loadVersion=useRef(0);
  const load = useCallback(async () => {
    const version=++loadVersion.current;setLoading(true);setError('');
    try{const result=await api.getAdminAlumni(search);if(version===loadVersion.current)setRows(result.alumni||[]);}
    catch(e:any){if(version===loadVersion.current)setError(e.message||'Unable to load alumni records.');}
    finally{if(version===loadVersion.current)setLoading(false);}
  },[search,user?.id]);
  useEffect(()=>{setRows([]);void load();return()=>{loadVersion.current+=1;};},[load]);
  useEffect(()=>{setShowForm(false);setEditing(null);setForm(emptyForm);setNotice('');setError('');setActionId(null);},[user?.id]);
  const startEdit = (row: AlumniRecord) => {
    setEditing(row.alumni_id);
    setForm({ full_name: row.full_name, graduation_year: row.graduation_year, last_class: row.last_class, contact_email: row.contact_email || '', contact_phone: row.contact_phone || '', current_occupation: row.current_occupation || '', achievements: row.achievements || '', notes: row.notes || '', contact_consent: row.contact_consent === true });
    setShowForm(true);
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault(); setSaving(true); setError(''); setNotice('');
    try {
      if (editing) await api.updateAlumni(editing, form as any); else await api.createAlumni(form as any);
      setNotice(editing ? 'Alumni record updated.' : 'Alumni record created.');
      setShowForm(false); setEditing(null); setForm(emptyForm); await load();
    } catch (e: any) { setError(e.message || 'Unable to save alumni record.'); }
    finally { setSaving(false); }
  };
  const toggleStatus = async (row: AlumniRecord) => {
    if(actionId||saving)return;setActionId(row.alumni_id);setError('');
    try{await api.updateAlumni(row.alumni_id,{status:row.status==='Active'?'Inactive':'Active'});await load();}
    catch(e:any){setError(e.message||'Unable to update status.');}
    finally{setActionId(null);}
  };
  return <section className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-bold text-neutral-900">Alumni Management</h2><p className="mt-1 text-sm text-neutral-500">Maintain former-student records and consent-based contact preferences.</p></div><div className="flex gap-2"><button type="button" onClick={() => void load()} disabled={loading||saving||actionId!==null} className="rounded-lg border bg-white px-3 py-2 text-sm font-semibold"><RefreshCw className={'inline h-4 w-4 '+(loading?'animate-spin':'')} /> Refresh</button><button type="button" disabled={saving||actionId!==null} onClick={() => { setEditing(null); setForm(emptyForm); setShowForm(true); }} className="rounded-lg bg-neutral-900 px-3 py-2 text-sm font-semibold text-white"><UserPlus className="mr-1 inline h-4 w-4"/> Add Alumni</button></div></div>
    {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}{notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>}
    <div className="relative"><Search className="absolute left-3 top-3 h-4 w-4 text-neutral-400"/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search by alumni name or last class..." className="w-full rounded-xl border py-2.5 pl-9 pr-3 text-sm"/></div>
    {showForm && <form onSubmit={save} className="space-y-3 rounded-2xl border bg-white p-4">
      <div className="flex items-center justify-between"><h3 className="font-bold">{editing ? 'Edit Alumni Record' : 'Add Alumni Record'}</h3><button type="button" disabled={saving} onClick={()=>setShowForm(false)} aria-label="Close form"><X className="h-4 w-4"/></button></div>
      <div className="grid gap-3 sm:grid-cols-2"><label className="text-xs font-semibold">Full name *<input required minLength={2} maxLength={120} value={form.full_name} onChange={e=>setForm({...form,full_name:e.target.value})} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label><label className="text-xs font-semibold">Graduation year *<input required type="number" min="1950" max={new Date().getFullYear()+1} value={form.graduation_year} onChange={e=>setForm({...form,graduation_year:Number(e.target.value)})} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label><label className="text-xs font-semibold">Last class *<input required maxLength={60} value={form.last_class} onChange={e=>setForm({...form,last_class:e.target.value})} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label><label className="text-xs font-semibold">Contact email<input type="email" maxLength={254} value={form.contact_email} onChange={e=>setForm({...form,contact_email:e.target.value})} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label><label className="text-xs font-semibold">Phone<input maxLength={30} value={form.contact_phone} onChange={e=>setForm({...form,contact_phone:e.target.value})} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label><label className="text-xs font-semibold">Current occupation<input maxLength={120} value={form.current_occupation} onChange={e=>setForm({...form,current_occupation:e.target.value})} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label></div>
      <label className="block text-xs font-semibold">Achievements<textarea maxLength={2000} value={form.achievements} onChange={e=>setForm({...form,achievements:e.target.value})} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label><label className="block text-xs font-semibold">Private admin notes<textarea maxLength={2000} value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label>
      <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={form.contact_consent} onChange={e=>setForm({...form,contact_consent:e.target.checked})}/> Alumni has explicitly agreed to receive school communications at the contact details above.</label>
      <div className="flex justify-end"><button disabled={saving||actionId!==null} className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-semibold text-white"><Save className="mr-1 inline h-4 w-4"/>{saving?'Saving...':'Save Record'}</button></div>
    </form>}
    <div className="overflow-x-auto rounded-xl border bg-white"><table className="w-full min-w-[760px] text-left text-sm"><thead className="bg-neutral-50 text-xs uppercase text-neutral-500"><tr><th className="p-3">Alumni</th><th className="p-3">Graduated</th><th className="p-3">Contact</th><th className="p-3">Occupation</th><th className="p-3">Status</th><th className="p-3">Actions</th></tr></thead><tbody className="divide-y">{rows.map(row=><tr key={row.alumni_id}><td className="p-3"><div className="font-semibold">{row.full_name}</div><div className="text-xs text-neutral-500">{row.last_class}</div></td><td className="p-3">{row.graduation_year}</td><td className="p-3 text-xs">{row.contact_consent ? <>{row.contact_email}<br/>{row.contact_phone}</> : <span className="text-neutral-400">No contact consent</span>}</td><td className="p-3">{row.current_occupation || '—'}</td><td className="p-3"><span className="rounded-full bg-neutral-100 px-2 py-1 text-xs">{row.status}</span></td><td className="p-3"><div className="flex gap-2"><button type="button" disabled={saving||actionId!==null} onClick={()=>startEdit(row)} className="text-xs font-semibold underline">Edit</button><button type="button" onClick={()=>void toggleStatus(row)} disabled={saving||actionId!==null} className="text-xs font-semibold underline">{row.status==='Active'?'Archive':'Reactivate'}</button></div></td></tr>)}</tbody></table>{!loading&&rows.length===0&&<p className="p-8 text-center text-sm text-neutral-500">No alumni records found. Add a record to begin the directory.</p>}{loading&&<p className="p-8 text-center text-sm text-neutral-500">Loading alumni records...</p>}</div>
  </section>;
};
