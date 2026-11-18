import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../services/api';
import type { ExamAttendanceRecord, ExamAttendanceStatus, ExamSeatingPlan, Teacher } from '../types';
import { RefreshCw, Save, ClipboardCheck } from 'lucide-react';

export const AdminExamAttendance: React.FC<{ teachers: Teacher[] }> = ({ teachers }) => {
  const [plans, setPlans] = useState<ExamSeatingPlan[]>([]);
  const [records, setRecords] = useState<ExamAttendanceRecord[]>([]);
  const [planId, setPlanId] = useState('');
  const [marks, setMarks] = useState<Record<string, { status: ExamAttendanceStatus; note: string }>>({});
  const [invigilators, setInvigilators] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const load = async () => {
    setLoading(true);
    try { const r = await api.getExamAttendance(); setPlans(r.plans); setRecords(r.records); setError(''); }
    catch (e: any) { setError(e?.message || 'Unable to load exam attendance.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);
  const selected = plans.find(p => p.plan_id === planId);
  const saved = records.find(r => r.plan_id === planId);
  useEffect(() => {
    if (!selected) { setMarks({}); setInvigilators([]); return; }
    const previous = records.find(r => r.plan_id === selected.plan_id);
    setMarks(Object.fromEntries(selected.seats.map(s => {
      const old = previous?.marks.find(m => m.student_id === s.student_id);
      return [s.student_id, { status: old?.status || 'Unmarked', note: old?.note || '' }];
    })));
    setInvigilators(previous?.invigilators.map(x => x.teacher_id) || []);
  }, [planId, records, plans]);
  const counts = useMemo(() => {
    const values = Object.values(marks);
    return { present: values.filter(x => x.status === 'Present').length, absent: values.filter(x => x.status === 'Absent').length, late: values.filter(x => x.status === 'Late').length, unmarked: values.filter(x => x.status === 'Unmarked').length };
  }, [marks]);
  const save = async () => {
    if (!selected) return;
    setBusy(true); setError('');
    try {
      await api.saveExamAttendance(selected.plan_id, { invigilator_ids: invigilators, marks: selected.seats.map(s => ({ student_id: s.student_id, ...marks[s.student_id] })) });
      await load();
    } catch (e: any) { setError(e?.message || 'Unable to save attendance.'); }
    finally { setBusy(false); }
  };
  const toggleInvigilator = (id: string, checked: boolean) => setInvigilators(old => checked ? [...old, id] : old.filter(x => x !== id));
  return <div className="space-y-6">
    <header className="flex items-center justify-between"><div><h2 className="text-2xl font-bold">Exam Attendance & Invigilation</h2><p className="text-sm text-neutral-500">Assign active teachers to rooms and record attendance against saved seating plans.</p></div><button onClick={() => void load()} className="rounded-xl border p-2" aria-label="Refresh"><RefreshCw size={17}/></button></header>
    {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    <div className="rounded-2xl border bg-white p-4 space-y-4">
      <label className="block text-sm font-medium">Seating plan<select className="mt-1 w-full rounded-lg border p-2" value={planId} onChange={e => setPlanId(e.target.value)}><option value="">Select exam / room</option>{plans.map(p => <option key={p.plan_id} value={p.plan_id}>{p.exam_title} · {p.exam_date} · {p.room} · {p.class_name} {p.section}</option>)}</select></label>
      {selected && <>
        <div className="grid gap-2 sm:grid-cols-4 text-sm"><div className="rounded-lg bg-neutral-50 p-3">Present: <b>{counts.present}</b></div><div className="rounded-lg bg-neutral-50 p-3">Absent: <b>{counts.absent}</b></div><div className="rounded-lg bg-neutral-50 p-3">Late: <b>{counts.late}</b></div><div className="rounded-lg bg-neutral-50 p-3">Unmarked: <b>{counts.unmarked}</b></div></div>
        <div><h3 className="font-semibold mb-2">Invigilators (maximum 5)</h3><div className="grid gap-2 sm:grid-cols-2">{teachers.filter(t => t.status === 'Active').map(t => <label key={t.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={invigilators.includes(t.id)} disabled={!invigilators.includes(t.id) && invigilators.length >= 5} onChange={e => toggleInvigilator(t.id, e.target.checked)}/>{t.name} <span className="text-neutral-500">· {t.subject}</span></label>)}</div></div>
        <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left"><th className="p-2">Seat</th><th className="p-2">Roll</th><th className="p-2">Student</th><th className="p-2">Attendance</th><th className="p-2">Note</th></tr></thead><tbody>{selected.seats.map(s => <tr key={s.student_id} className="border-b"><td className="p-2">{s.seat_number}</td><td className="p-2">{s.roll_no}</td><td className="p-2">{s.student_name}</td><td className="p-2"><select className="rounded border p-1" value={marks[s.student_id]?.status || 'Unmarked'} onChange={e => setMarks(old => ({ ...old, [s.student_id]: { ...(old[s.student_id] || { note: '' }), status: e.target.value as ExamAttendanceStatus } }))}>{(['Unmarked','Present','Absent','Late','Excused'] as ExamAttendanceStatus[]).map(v => <option key={v}>{v}</option>)}</select></td><td className="p-2"><input aria-label={'Note for ' + s.student_name} maxLength={300} className="w-40 rounded border p-1" value={marks[s.student_id]?.note || ''} onChange={e => setMarks(old => ({ ...old, [s.student_id]: { ...(old[s.student_id] || { status: 'Unmarked' }), note: e.target.value } }))}/></td></tr>)}</tbody></table></div>
        <button disabled={busy || counts.unmarked > 0} onClick={() => void save()} className="inline-flex items-center gap-2 rounded-xl bg-neutral-900 px-4 py-2 text-white disabled:opacity-50"><Save size={16}/>{busy ? 'Saving…' : saved ? 'Update attendance' : 'Save attendance'}</button>
        {counts.unmarked > 0 && <p className="text-xs text-amber-700">Mark every student before saving.</p>}
      </>}
    </div>
    {loading && <p className="text-sm text-neutral-500">Loading attendance plans…</p>}
  </div>;
};
