import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { CalendarDays, ChevronLeft, ChevronRight, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { api } from '../services/api';
import type { SchoolEvent } from '../types';

type EventCategory = 'Academic' | 'Holiday' | 'Sports' | 'Meeting' | 'Activity' | 'Other';
type EventForm = { title: string; description: string; date: string; time: string; location: string; category: EventCategory; status: SchoolEvent['status'] };
const schoolToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const schoolMonth=()=>{const [year,month]=schoolToday().split('-').map(Number);return new Date(year,month-1,1);};
const emptyForm = (): EventForm => ({ title: '', description: '', date: schoolToday(), time: '09:00 AM', location: 'Campus Grounds, Paharpur', category: 'Academic', status: 'Upcoming' });
const categoryOptions: EventCategory[] = ['Academic', 'Holiday', 'Sports', 'Meeting', 'Activity', 'Other'];

function monthLabel(date: Date) { return date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }); }
function dateKey(date: Date) { return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-'); }

export const AdminSchoolCalendar: React.FC = () => {
  const {user}=useAuth();
  const [events, setEvents] = useState<SchoolEvent[]>([]);
  const [month, setMonth] = useState(schoolMonth);
  const [form, setForm] = useState<EventForm>(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [actionId,setActionId]=useState<string|null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const loadVersion=useRef(0);
  const loadEvents=useCallback(async()=>{
    const version=++loadVersion.current;setLoading(true);setError('');
    try{const rows=await api.getEvents();if(version===loadVersion.current)setEvents(Array.isArray(rows)?rows:[]);}
    catch(err:any){if(version===loadVersion.current)setError(err?.message||'Unable to load school calendar.');}
    finally{if(version===loadVersion.current)setLoading(false);}
  },[user?.id]);
  useEffect(()=>{setEvents([]);void loadEvents();return()=>{loadVersion.current+=1;};},[loadEvents]);
  useEffect(()=>{setShowForm(false);setEditingId(null);setForm(emptyForm());setError('');setSuccess('');setActionId(null);},[user?.id]);
  const actionLock=useRef(false);

  const monthDays = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const offset = first.getDay();
    const count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    return [...Array(offset).fill(null), ...Array.from({ length: count }, (_, i) => new Date(month.getFullYear(), month.getMonth(), i + 1))];
  }, [month]);

  const eventsByDate = useMemo(() => events.reduce<Record<string, SchoolEvent[]>>((acc, event) => {
    (acc[event.date] ||= []).push(event); return acc;
  }, {}), [events]);

  const visibleEvents = useMemo(() => events.filter(event => event.date.startsWith(dateKey(month).slice(0, 7))).sort((a, b) => a.date.localeCompare(b.date)), [events, month]);

  const startCreate = (date?: string) => { setEditingId(null); setForm({ ...emptyForm(), date: date || schoolToday() }); setShowForm(true); setError(''); setSuccess(''); };
  const startEdit = (event: SchoolEvent) => {
    setEditingId(event.id);
    setForm({ title: event.title, description: event.description || '', date: event.date, time: event.time || '09:00 AM', location: event.location || '', category: (categoryOptions.includes(event.category as EventCategory) ? event.category : 'Other') as EventCategory, status: event.status || 'Upcoming' });
    setShowForm(true); setError(''); setSuccess('');
  };

  const saveEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim() || !form.date) { setError('Event title and date are required.'); return; }
    if(actionLock.current)return;
    actionLock.current=true;setSaving(true);setActionId(editingId||'create');setError('');
    try {
      const payload = { ...form, title: form.title.trim(), description: form.description.trim(), location: form.location.trim(), category: form.category };
      if (editingId) await api.updateEvent(editingId, payload);
      else await api.createEvent(payload);
      setShowForm(false); setEditingId(null); setForm(emptyForm()); setSuccess(editingId ? 'Calendar entry updated.' : 'Calendar entry created.');
      await loadEvents();
    } catch (err: any) { setError(err?.message || 'Could not save calendar entry.'); }
    finally { actionLock.current=false;setSaving(false);setActionId(null); }
  };

  const removeEvent = async (event: SchoolEvent) => {
    if(actionLock.current||!window.confirm('Delete this calendar entry?'))return;
    actionLock.current=true;setActionId(event.id);setError('');setSuccess('');
    try{await api.deleteEvent(event.id);setEvents(current=>current.filter(item=>item.id!==event.id));setSuccess('Calendar entry deleted.');}
    catch(err:any){setError(err?.message||'Could not delete calendar entry.');}
    finally{actionLock.current=false;setActionId(null);}
  };

  return (
    <section className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div><div className="flex items-center gap-2"><CalendarDays className="h-6 w-6 text-indigo-700" /><h2 className="text-2xl font-bold text-neutral-900">School Calendar</h2></div><p className="mt-1 text-sm text-neutral-500">Plan academic dates, holidays, sports, meetings and school activities in one shared calendar.</p></div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void loadEvents()} disabled={loading||actionId!==null} className="inline-flex items-center gap-2 rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm font-semibold text-neutral-700"><RefreshCw className="h-4 w-4" /> Refresh</button>
          <button type="button" onClick={() => startCreate(schoolToday())} disabled={saving||actionId!==null} className="inline-flex items-center gap-2 rounded-xl bg-indigo-700 px-4 py-2 text-sm font-semibold text-white"><Plus className="h-4 w-4" /> Add calendar entry</button>
        </div>
      </header>

      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</div>}
      {success && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{success}</div>}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(300px,0.8fr)]">
        <div className="rounded-2xl border border-neutral-200 bg-white p-4 sm:p-6">
          <div className="mb-5 flex items-center justify-between gap-3"><button type="button" aria-label="Previous month" onClick={() => setMonth(value => new Date(value.getFullYear(), value.getMonth() - 1, 1))} className="rounded-lg border p-2 hover:bg-neutral-50"><ChevronLeft className="h-4 w-4" /></button><h3 className="text-lg font-bold text-neutral-900">{monthLabel(month)}</h3><button type="button" aria-label="Next month" onClick={() => setMonth(value => new Date(value.getFullYear(), value.getMonth() + 1, 1))} className="rounded-lg border p-2 hover:bg-neutral-50"><ChevronRight className="h-4 w-4" /></button></div>
          <div className="grid grid-cols-7 gap-1 text-center text-xs font-semibold text-neutral-500">{['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(day => <div key={day} className="py-2">{day}</div>)}</div>
          <div className="grid grid-cols-7 gap-1">
            {monthDays.map((day, index) => {
              if (!day) return <div key={'blank-'+index} className="min-h-20 rounded-lg bg-neutral-50/60 sm:min-h-24" />;
              const key = dateKey(day); const dayEvents = eventsByDate[key] || []; const today = key === schoolToday();
              return <div key={key} className={'min-h-20 rounded-lg border p-1.5 sm:min-h-24 ' + (today ? 'border-indigo-400 bg-indigo-50/50' : 'border-neutral-100 bg-white')}>
                <div className="flex items-center justify-between"><span className={'text-xs font-semibold ' + (today ? 'text-indigo-700' : 'text-neutral-700')}>{day.getDate()}</span><button type="button" aria-label={'Add event on '+key} onClick={() => startCreate(key)} className="rounded p-0.5 text-neutral-400 hover:bg-neutral-100 hover:text-indigo-700"><Plus className="h-3.5 w-3.5" /></button></div>
                <div className="mt-1 space-y-1">{dayEvents.slice(0, 2).map(event => <div key={event.id} title={event.title} className={'truncate rounded px-1 py-0.5 text-[10px] font-medium ' + (event.category === 'Holiday' ? 'bg-amber-100 text-amber-900' : 'bg-indigo-100 text-indigo-900')}>{event.title}</div>)}{dayEvents.length > 2 && <div className="text-[10px] text-neutral-500">+{dayEvents.length - 2} more</div>}</div>
              </div>;
            })}
          </div>
          <div className="mt-4 flex flex-wrap gap-4 text-xs text-neutral-500"><span className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm bg-indigo-200" /> Events</span><span className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm bg-amber-200" /> Holidays</span></div>
        </div>

        <aside className="rounded-2xl border border-neutral-200 bg-white p-4 sm:p-6">
          <div className="mb-4 flex items-center justify-between"><div><h3 className="font-bold text-neutral-900">This month</h3><p className="text-xs text-neutral-500">{visibleEvents.length} calendar {visibleEvents.length === 1 ? 'entry' : 'entries'}</p></div></div>
          {loading ? <p className="py-8 text-center text-sm text-neutral-500">Loading calendar…</p> : visibleEvents.length === 0 ? <div className="py-8 text-center text-sm text-neutral-500">No entries for this month yet.</div> : <div className="max-h-[620px] space-y-3 overflow-y-auto">{visibleEvents.map(event => <article key={event.id} className="rounded-xl border border-neutral-100 p-3"><div className="flex items-start justify-between gap-2"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="text-xs font-bold text-indigo-700">{new Intl.DateTimeFormat('en-PK',{timeZone:'Asia/Karachi',month:'short',day:'numeric'}).format(new Date(event.date+'T12:00:00+05:00'))}</span><span className="rounded-full bg-neutral-100 px-2 py-0.5 text-[10px] font-semibold text-neutral-600">{event.category || 'General'}</span></div><h4 className="mt-1 font-semibold text-neutral-900">{event.title}</h4><p className="mt-1 text-xs text-neutral-500">{event.time} · {event.location}</p>{event.description && <p className="mt-2 text-xs leading-relaxed text-neutral-600">{event.description}</p>}</div><div className="flex shrink-0 gap-1"><button type="button" aria-label={'Edit '+event.title} onClick={() => startEdit(event)} disabled={actionId!==null} className="rounded-lg p-2 text-neutral-500 hover:bg-neutral-100 hover:text-indigo-700"><Pencil className="h-4 w-4" /></button><button type="button" aria-label={'Delete '+event.title} onClick={() => void removeEvent(event)} disabled={actionId!==null} className="rounded-lg p-2 text-neutral-500 hover:bg-rose-50 hover:text-rose-700"><Trash2 className="h-4 w-4" /></button></div></div></article>)}</div>}
        </aside>
      </div>

      {showForm && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3" role="dialog" aria-modal="true" aria-labelledby="calendar-form-title"><form onSubmit={saveEvent} className="max-h-[92vh] w-full max-w-xl space-y-4 overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl sm:p-6">
        <div className="flex items-center justify-between"><h3 id="calendar-form-title" className="text-lg font-bold text-neutral-900">{editingId ? 'Edit calendar entry' : 'Add calendar entry'}</h3><button type="button" aria-label="Close form" onClick={() => setShowForm(false)} disabled={saving} className="rounded-lg p-2 hover:bg-neutral-100 disabled:opacity-50"><X className="h-4 w-4" /></button></div>
        <div className="grid gap-3 sm:grid-cols-2"><label className="space-y-1 text-xs font-semibold text-neutral-700 sm:col-span-2">Title<input required maxLength={300} value={form.title} onChange={e => setForm(v => ({...v,title:e.target.value}))} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm" placeholder="e.g. Mid-term examinations" /></label>
          <label className="space-y-1 text-xs font-semibold text-neutral-700">Date<input required type="date" value={form.date} onChange={e => setForm(v => ({...v,date:e.target.value}))} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm" /></label>
          <label className="space-y-1 text-xs font-semibold text-neutral-700">Category<select value={form.category} onChange={e => setForm(v => ({...v,category:e.target.value as EventCategory}))} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm">{categoryOptions.map(option => <option key={option}>{option}</option>)}</select></label>
          <label className="space-y-1 text-xs font-semibold text-neutral-700">Time<input value={form.time} onChange={e => setForm(v => ({...v,time:e.target.value}))} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm" placeholder="09:00 AM" /></label>
          <label className="space-y-1 text-xs font-semibold text-neutral-700">Status<select value={form.status} onChange={e => setForm(v => ({...v,status:e.target.value as SchoolEvent['status']}))} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm"><option>Upcoming</option><option>Ongoing</option><option>Completed</option></select></label>
          <label className="space-y-1 text-xs font-semibold text-neutral-700 sm:col-span-2">Location<input maxLength={250} value={form.location} onChange={e => setForm(v => ({...v,location:e.target.value}))} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm" /></label>
          <label className="space-y-1 text-xs font-semibold text-neutral-700 sm:col-span-2">Description<textarea maxLength={5000} rows={3} value={form.description} onChange={e => setForm(v => ({...v,description:e.target.value}))} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm" /></label>
        </div>
        <div className="flex justify-end gap-2 border-t pt-4"><button type="button" onClick={() => setShowForm(false)} disabled={saving} className="rounded-xl border px-4 py-2 text-sm font-semibold text-neutral-700 disabled:opacity-50">Cancel</button><button disabled={saving||actionId!==null} type="submit" className="rounded-xl bg-indigo-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : editingId ? 'Save changes' : 'Create entry'}</button></div>
      </form></div>}
    </section>
  );
};
