import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { Award, ClipboardCheck, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { api } from '../services/api';
import type { Teacher, StaffPerformanceReview } from '../types';

const ratingLabels: Array<{ key: keyof StaffPerformanceReview['ratings']; label: string }> = [
  { key: 'teaching_quality', label: 'Teaching quality' },
  { key: 'punctuality', label: 'Punctuality & reliability' },
  { key: 'classroom_management', label: 'Classroom management' },
  { key: 'student_engagement', label: 'Student engagement' },
  { key: 'professional_development', label: 'Professional development' },
];
const emptyRatings: StaffPerformanceReview['ratings'] = { teaching_quality: 3, punctuality: 3, classroom_management: 3, student_engagement: 3, professional_development: 3 };

export const AdminStaffPerformanceReviews: React.FC<{ teachers: Teacher[] }> = ({ teachers }) => {
  const {user}=useAuth();
  const scopeRef=useRef(user?.id||'');scopeRef.current=user?.id||'';
  const [reviews, setReviews] = useState<StaffPerformanceReview[]>([]);
  const loadVersion=useRef(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [actionId,setActionId]=useState<string|null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ teacher_id: '', review_period: '', strengths: '', improvement_areas: '', goals: '', confidential_note: '' });
  const [ratings, setRatings] = useState(emptyRatings);
  const load = useCallback(async () => {
    const version=++loadVersion.current;setLoading(true);setError('');
    try { const result = await api.getStaffPerformanceReviews(); if(version===loadVersion.current)setReviews(result.reviews || []); }
    catch (err: any) { if(version===loadVersion.current)setError(err.message || 'Unable to load reviews.'); }
    finally { if(version===loadVersion.current)setLoading(false); }
  },[user?.id]);
  useEffect(() => { setReviews([]);setShowForm(false);setForm({teacher_id:'',review_period:'',strengths:'',improvement_areas:'',goals:'',confidential_note:''});setRatings(emptyRatings);setError('');setActionId(null);void load();return()=>{loadVersion.current+=1;}; },[load]);

  const filtered = useMemo(() => reviews.filter(r => (r.teacher_name + ' ' + r.subject + ' ' + r.review_period).toLowerCase().includes(search.toLowerCase())), [reviews, search]);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();if(saving||actionId)return;const scope=scopeRef.current;setSaving(true);setError('');
    try {
      await api.createStaffPerformanceReview({ ...form, ratings });
      if(scopeRef.current===scope){setShowForm(false);setForm({teacher_id:'',review_period:'',strengths:'',improvement_areas:'',goals:'',confidential_note:''});setRatings(emptyRatings);await load();}
    } catch (err: any) { if(scopeRef.current===scope)setError(err.message || 'Unable to save review.'); }
    finally { if(scopeRef.current===scope)setSaving(false); }
  };
  const remove = async (review: StaffPerformanceReview) => {
    if(actionId||saving||!window.confirm('Delete this performance review? This action cannot be undone.'))return;
    const scope=scopeRef.current;setActionId(review.review_id);setError('');
    try { await api.deleteStaffPerformanceReview(review.review_id);if(scopeRef.current===scope)await load(); }
    catch (err: any) { if(scopeRef.current===scope)setError(err.message || 'Unable to delete review.'); }
    finally { if(scopeRef.current===scope)setActionId(null); }
  };
  if(user?.role!=='admin'&&user?.role!=='super_admin')return <div role="alert" className="rounded-xl border bg-white p-6 text-sm text-neutral-600">You do not have permission to view staff performance reviews.</div>;
  return <div className="space-y-5">
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div><h2 className="text-2xl font-bold text-neutral-900">Staff Performance Reviews</h2><p className="text-xs text-neutral-500 mt-1">Private, admin-only teacher appraisals with a consistent five-area rating rubric.</p></div>
      <button onClick={() => setShowForm(true)} disabled={saving||actionId!==null} className="inline-flex items-center gap-2 rounded-lg bg-emerald-900 px-4 py-2.5 text-xs font-semibold text-white"><Plus className="h-4 w-4"/>New review</button>
    </div>
    <div className="flex flex-col sm:flex-row gap-3">
      <div className="relative flex-1"><Search className="absolute left-3 top-2.5 h-4 w-4 text-neutral-400"/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search teacher or review period" className="w-full rounded-lg border border-neutral-200 bg-white py-2 pl-9 pr-3 text-sm"/></div>
      <button onClick={() => void load()} disabled={loading||saving||actionId!==null} className="inline-flex items-center justify-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs font-semibold text-neutral-700"><RefreshCw className="h-4 w-4"/>Refresh</button>
    </div>
    {error && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">{error}</div>}
    {loading ? <div className="rounded-xl bg-white p-10 text-center text-sm text-neutral-500">Loading reviews…</div> : filtered.length === 0 ? <div className="rounded-xl border border-dashed border-neutral-300 bg-white p-10 text-center"><Award className="mx-auto h-8 w-8 text-neutral-300"/><p className="mt-2 text-sm font-semibold text-neutral-700">No performance reviews yet</p><p className="mt-1 text-xs text-neutral-500">Create the first appraisal when a review period is complete.</p></div> : <div className="grid gap-3 md:grid-cols-2">
      {filtered.map(review => <article key={review.review_id} className="rounded-xl border border-neutral-200 bg-white p-4 shadow-xs">
        <div className="flex items-start justify-between gap-3"><div><h3 className="font-semibold text-sm text-neutral-900">{review.teacher_name}</h3><p className="text-xs text-neutral-500">{review.subject || 'Faculty'} · {review.review_period}</p></div><button aria-label="Delete review" onClick={() => void remove(review)} disabled={saving||actionId!==null} className="rounded-md p-2 text-neutral-400 hover:bg-rose-50 hover:text-rose-700"><Trash2 className="h-4 w-4"/></button></div>
        <div className="my-3 flex items-center gap-2"><span className="text-2xl font-bold text-emerald-900">{review.overall_score.toFixed(2)}</span><span className="text-xs text-neutral-500">/ 5 overall</span></div>
        <div className="space-y-2">{ratingLabels.map(item => <div key={item.key} className="flex items-center justify-between gap-3 text-xs"><span className="text-neutral-600">{item.label}</span><span className="font-semibold tabular-nums text-neutral-900">{review.ratings[item.key]} / 5</span></div>)}</div>
        {review.strengths && <p className="mt-3 text-xs text-neutral-600"><b>Strengths:</b> {review.strengths}</p>}
        {review.improvement_areas && <p className="mt-2 text-xs text-neutral-600"><b>Improvement:</b> {review.improvement_areas}</p>}
        {review.goals && <p className="mt-2 text-xs text-neutral-600"><b>Next goals:</b> {review.goals}</p>}
        {review.confidential_note && <p className="mt-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-900"><b>Confidential:</b> {review.confidential_note}</p>}
        <p className="mt-3 border-t border-neutral-100 pt-2 text-[10px] text-neutral-400">Reviewed by {review.reviewed_by_name} · {review.created_at ? new Intl.DateTimeFormat('en-PK',{timeZone:'Asia/Karachi',dateStyle:'medium'}).format(new Date(review.created_at)) : ''}</p>
      </article>)}
    </div>}
    {showForm && <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="staff-review-title">
      <form onSubmit={submit} className="max-h-[90vh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl">
        <div className="flex items-center justify-between"><div><h3 id="staff-review-title" className="font-bold text-neutral-900">New staff appraisal</h3><p className="text-xs text-neutral-500">Only administrators can access these records.</p></div><button type="button" onClick={()=>setShowForm(false)} disabled={saving} aria-label="Close" className="rounded-lg p-2 hover:bg-neutral-100"><X className="h-4 w-4"/></button></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-semibold text-neutral-700">Teacher<select required value={form.teacher_id} onChange={e=>setForm({...form,teacher_id:e.target.value})} className="mt-1 w-full rounded-lg border border-neutral-200 p-2"><option value="">Select teacher</option>{teachers.map(t=><option key={t.id} value={t.id}>{t.name} · {t.subject}</option>)}</select></label>
          <label className="text-xs font-semibold text-neutral-700">Review period<input required minLength={3} value={form.review_period} onChange={e=>setForm({...form,review_period:e.target.value})} placeholder="e.g. Term 1 · 2026–27" maxLength={80} className="mt-1 w-full rounded-lg border border-neutral-200 p-2"/></label>
        </div>
        <div className="rounded-xl border border-neutral-200 p-3"><h4 className="mb-3 flex items-center gap-2 text-xs font-bold text-neutral-800"><ClipboardCheck className="h-4 w-4"/>Performance rubric (1 = Needs improvement, 5 = Excellent)</h4><div className="grid gap-3 sm:grid-cols-2">{ratingLabels.map(item=><label key={item.key} className="text-xs text-neutral-700">{item.label}<select value={ratings[item.key]} onChange={e=>setRatings({...ratings,[item.key]:Number(e.target.value) as 1|2|3|4|5})} className="mt-1 w-full rounded-lg border border-neutral-200 bg-white p-2">{[1,2,3,4,5].map(n=><option key={n} value={n}>{n} / 5</option>)}</select></label>)}</div></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-semibold text-neutral-700">Strengths<textarea value={form.strengths} onChange={e=>setForm({...form,strengths:e.target.value})} maxLength={2000} rows={3} className="mt-1 w-full rounded-lg border border-neutral-200 p-2 font-normal"/></label>
          <label className="text-xs font-semibold text-neutral-700">Areas for improvement<textarea value={form.improvement_areas} onChange={e=>setForm({...form,improvement_areas:e.target.value})} maxLength={2000} rows={3} className="mt-1 w-full rounded-lg border border-neutral-200 p-2 font-normal"/></label>
          <label className="text-xs font-semibold text-neutral-700">Next review goals<textarea value={form.goals} onChange={e=>setForm({...form,goals:e.target.value})} maxLength={2000} rows={3} className="mt-1 w-full rounded-lg border border-neutral-200 p-2 font-normal"/></label>
          <label className="text-xs font-semibold text-neutral-700">Confidential admin note<textarea value={form.confidential_note} onChange={e=>setForm({...form,confidential_note:e.target.value})} maxLength={2000} rows={3} className="mt-1 w-full rounded-lg border border-neutral-200 p-2 font-normal"/></label>
        </div>
        <div className="flex justify-end gap-2 border-t border-neutral-100 pt-3"><button type="button" onClick={()=>setShowForm(false)} disabled={saving} className="rounded-lg bg-neutral-100 px-4 py-2 text-xs font-semibold text-neutral-700">Cancel</button><button disabled={saving} type="submit" className="rounded-lg bg-emerald-900 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">{saving?'Saving…':'Save performance review'}</button></div>
      </form>
    </div>}
  </div>;
};
