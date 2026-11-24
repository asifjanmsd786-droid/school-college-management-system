import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { BookOpen, CalendarDays, Clock3, Plus, RefreshCw, CheckCircle2 } from 'lucide-react';
import { api } from '../services/api';
import type { LessonPlan } from '../types';

interface Props { classes: string[]; subject: string; }
const today = () => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
export const TeacherLessonPlanner: React.FC<Props> = ({ classes, subject }) => {
  const {user}=useAuth();
  const [plans, setPlans] = useState<LessonPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [filter, setFilter] = useState('all');
  const [form, setForm] = useState({ class_name: classes[0] || '', section: 'A', subject: subject || '', lesson_date: today(), topic: '', learning_objectives: '', teaching_materials: '', activities: '', homework: '', duration_minutes: 40 });
  const loadVersion=useRef(0);
  const load=useCallback(async()=>{const version=++loadVersion.current;setLoading(true);setError('');try{const result=await api.getTeacherLessonPlans();if(version===loadVersion.current)setPlans(result.plans||[]);}catch(e:any){if(version===loadVersion.current)setError(e?.message||'Unable to load lesson plans.');}finally{if(version===loadVersion.current)setLoading(false);}},[user?.id]);
  useEffect(()=>{setPlans([]);void load();return()=>{loadVersion.current+=1;};},[load]);
  useEffect(()=>{setForm(current=>({...current,class_name:classes.includes(current.class_name)?current.class_name:(classes[0]||''),subject:subject||''}));},[classes,subject]);
  const visible = useMemo(() => plans.filter(p => filter === 'all' || p.status === filter), [plans, filter]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setSaving(true); setError(''); setMessage('');
    try { await api.createTeacherLessonPlan(form); setMessage('Lesson plan saved as Draft.'); setShowForm(false); setForm(v => ({ ...v, topic: '', learning_objectives: '', teaching_materials: '', activities: '', homework: '' })); await load(); }
    catch (e: any) { setError(e?.message || 'Unable to save lesson plan.'); } finally { setSaving(false); }
  };
  const updateStatus = async (plan: LessonPlan, status: LessonPlan['status']) => {
    setSaving(true); setError(''); setMessage('');
    try { await api.updateTeacherLessonPlan(plan.plan_id, status); setMessage('Lesson status updated.'); await load(); }
    catch (e: any) { setError(e?.message || 'Unable to update lesson status.'); } finally { setSaving(false); }
  };
  return <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-bold text-neutral-900">My Lesson Planner</h2><p className="text-sm text-neutral-500">Prepare lesson objectives, classroom activities and homework for your assigned classes.</p></div><div className="flex gap-2"><button onClick={() => void load()} className="rounded-xl border px-3 py-2 text-xs font-semibold"><RefreshCw className="mr-1 inline h-3.5 w-3.5"/>Refresh</button><button onClick={() => setShowForm(v => !v)} className="rounded-xl bg-emerald-900 px-3 py-2 text-xs font-semibold text-white"><Plus className="mr-1 inline h-3.5 w-3.5"/>New lesson plan</button></div></div>
    <div className="flex flex-wrap gap-2">{['all','Draft','Planned','Taught'].map(x=><button key={x} onClick={()=>setFilter(x)} className={'rounded-full px-3 py-1.5 text-xs font-semibold '+(filter===x?'bg-emerald-900 text-white':'bg-neutral-100 text-neutral-700')}>{x==='all'?'All plans':x}</button>)}</div>
    {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}{message&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{message}</p>}
    {showForm&&<form onSubmit={submit} className="grid gap-3 rounded-2xl border bg-white p-4 sm:grid-cols-2">
      <h3 className="font-bold sm:col-span-2">Prepare a lesson</h3>
      <label className="text-xs font-semibold">Class<select required value={form.class_name} onChange={e=>setForm({...form,class_name:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5">{classes.map(c=><option key={c} value={c}>{c}</option>)}</select></label>
      <label className="text-xs font-semibold">Section<input required maxLength={60} value={form.section} onChange={e=>setForm({...form,section:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5"/></label>
      <label className="text-xs font-semibold">Subject<input required maxLength={120} value={form.subject} onChange={e=>setForm({...form,subject:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5"/></label>
      <label className="text-xs font-semibold">Lesson date<input required type="date" value={form.lesson_date} onChange={e=>setForm({...form,lesson_date:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5"/></label>
      <label className="text-xs font-semibold sm:col-span-2">Topic<input required maxLength={180} value={form.topic} onChange={e=>setForm({...form,topic:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5"/></label>
      <label className="text-xs font-semibold">Learning objectives<textarea maxLength={2000} rows={3} value={form.learning_objectives} onChange={e=>setForm({...form,learning_objectives:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5"/></label>
      <label className="text-xs font-semibold">Teaching materials<textarea maxLength={1000} rows={3} value={form.teaching_materials} onChange={e=>setForm({...form,teaching_materials:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5"/></label>
      <label className="text-xs font-semibold sm:col-span-2">Classroom activities<textarea maxLength={3000} rows={3} value={form.activities} onChange={e=>setForm({...form,activities:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5"/></label>
      <label className="text-xs font-semibold">Homework / follow-up<textarea maxLength={1000} rows={2} value={form.homework} onChange={e=>setForm({...form,homework:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5"/></label>
      <label className="text-xs font-semibold">Duration (minutes)<input type="number" min="5" max="240" step="5" required value={form.duration_minutes} onChange={e=>setForm({...form,duration_minutes:Number(e.target.value)})} className="mt-1 w-full rounded-lg border p-2.5"/></label>
      <div className="flex gap-2 sm:col-span-2"><button disabled={saving||!classes.length} className="rounded-lg bg-emerald-900 px-4 py-2 text-xs font-bold text-white disabled:opacity-50">{saving?'Saving...':'Save lesson plan'}</button><button type="button" onClick={()=>setShowForm(false)} className="rounded-lg border px-4 py-2 text-xs">Cancel</button></div>
    </form>}
    {loading?<p className="py-8 text-center text-sm text-neutral-500">Loading lesson plans...</p>:visible.length===0?<div className="rounded-xl border border-dashed p-8 text-center text-sm text-neutral-500"><BookOpen className="mx-auto mb-2 h-7 w-7"/>No lesson plans in this view yet.</div>:<div className="grid gap-3 lg:grid-cols-2">{visible.map(plan=><article key={plan.plan_id} className="rounded-2xl border bg-white p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="text-xs font-semibold text-emerald-800">{plan.subject} · {plan.class_name} ({plan.section})</p><h3 className="mt-1 font-bold text-neutral-900">{plan.topic}</h3></div><span className="rounded-full bg-neutral-100 px-2.5 py-1 text-[11px] font-semibold">{plan.status}</span></div>
      <div className="flex flex-wrap gap-3 text-xs text-neutral-500"><span><CalendarDays className="mr-1 inline h-3.5 w-3.5"/>{plan.lesson_date}</span><span><Clock3 className="mr-1 inline h-3.5 w-3.5"/>{plan.duration_minutes} min</span></div>
      {plan.learning_objectives&&<p className="text-sm"><strong>Objectives:</strong> {plan.learning_objectives}</p>}{plan.teaching_materials&&<p className="text-sm"><strong>Materials:</strong> {plan.teaching_materials}</p>}{plan.activities&&<p className="text-sm whitespace-pre-wrap"><strong>Activities:</strong> {plan.activities}</p>}{plan.homework&&<p className="text-sm"><strong>Homework:</strong> {plan.homework}</p>}
      <div className="flex flex-wrap gap-2 border-t pt-3">{plan.status==='Draft'&&<button disabled={saving} onClick={()=>void updateStatus(plan,'Planned')} className="rounded-lg border px-3 py-1.5 text-xs font-semibold">Mark planned</button>}{plan.status==='Planned'&&plan.lesson_date<=today()&&<button disabled={saving} onClick={()=>void updateStatus(plan,'Taught')} className="rounded-lg bg-emerald-900 px-3 py-1.5 text-xs font-semibold text-white"><CheckCircle2 className="mr-1 inline h-3.5 w-3.5"/>Mark taught</button>}</div>
    </article>)}</div>}
  </div>;
};
