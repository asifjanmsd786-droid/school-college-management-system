import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { CalendarDays, Clock3, DoorOpen, Trash2, AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react';
import { api } from '../services/api';
import type { ClassItem, Teacher, TimetableEntry, ResourceBooking } from '../types';

interface AdminClassroomResourceBookingProps {
  timetable: TimetableEntry[];
  classes: ClassItem[];
  teachers: Teacher[];
}

const RESOURCES = [
  'Science Laboratory',
  'Computer Laboratory',
  'Library',
  'Auditorium',
  'Sports Ground',
  'Conference Room',
  'Multimedia Projector',
];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const schoolToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const schoolTime = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
const validDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const validTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const overlaps = (startA: string, endA: string, startB: string, endB: string) => startA < endB && startB < endA;
const formatDate = (value: string) => new Intl.DateTimeFormat('en-PK', { timeZone: 'Asia/Karachi', dateStyle: 'medium' }).format(new Date(value + 'T12:00:00+05:00'));

export const AdminClassroomResourceBooking: React.FC<AdminClassroomResourceBookingProps> = ({ timetable, classes, teachers }) => {
  const { user } = useAuth();
  const [resource, setResource] = useState(RESOURCES[0]);
  const [purpose, setPurpose] = useState('');
  const [date, setDate] = useState(schoolToday);
  const [startTime, setStartTime] = useState('10:00');
  const [endTime, setEndTime] = useState('11:00');
  const [className, setClassName] = useState('');
  const [teacherId, setTeacherId] = useState('');
  const [bookings, setBookings] = useState<ResourceBooking[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const loadVersion = useRef(0);
  const teacherName = teachers.find(item => item.id === teacherId)?.name || '';

  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoading(true);
    setError('');
    try {
      const result = await api.getResourceBookings();
      if (version === loadVersion.current) setBookings(result.bookings || []);
    } catch (err: any) {
      if (version === loadVersion.current) setError(err.message || 'Unable to load saved bookings.');
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    setBookings([]);
    setResource(RESOURCES[0]);
    setPurpose('');
    setDate(schoolToday());
    setStartTime('10:00');
    setEndTime('11:00');
    setClassName('');
    setTeacherId('');
    setMessage('');
    setError('');
    setBusyId(null);
    void load();
    return () => { loadVersion.current += 1; };
  }, [load]);

  const dayName = validDate(date) ? DAY_NAMES[new Date(date + 'T12:00:00+05:00').getUTCDay()] : '';
  const conflict = useMemo(() => {
    if (!validDate(date) || !validTime(startTime) || !validTime(endTime) || startTime >= endTime) return '';
    const sameDayTimetable = timetable.filter(entry => entry.day === dayName);
    const roomConflict = sameDayTimetable.find(entry =>
      entry.room.trim().toLowerCase() === resource.trim().toLowerCase() &&
      overlaps(startTime, endTime, entry.start_time, entry.end_time)
    );
    if (roomConflict) return `${resource} is already assigned to ${roomConflict.class_name} (${roomConflict.section}) for ${roomConflict.start_time}–${roomConflict.end_time}.`;
    const teacherConflict = sameDayTimetable.find(entry =>
      teacherName && entry.teacher_name.toLowerCase() === teacherName.toLowerCase() &&
      overlaps(startTime, endTime, entry.start_time, entry.end_time)
    );
    if (teacherConflict) return `${teacherName} already has ${teacherConflict.class_name} (${teacherConflict.section}) at this time.`;
    const savedConflict = bookings.find(item =>
      item.status === 'Booked' &&
      item.booking_date === date &&
      (item.resource.toLowerCase() === resource.toLowerCase() || (teacherId && item.teacher_id === teacherId)) &&
      overlaps(startTime, endTime, item.start_time, item.end_time)
    );
    if (savedConflict) return savedConflict.resource.toLowerCase() === resource.toLowerCase()
      ? `${resource} already has a saved booking from ${savedConflict.start_time} to ${savedConflict.end_time} on this date.`
      : `${teacherName} already has another saved booking from ${savedConflict.start_time} to ${savedConflict.end_time} on this date.`;
    return '';
  }, [date, startTime, endTime, dayName, timetable, resource, teacherName, teacherId, bookings]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || busyId) return;
    setMessage('');
    setError('');
    if (!purpose.trim()) return setError('Please enter the booking purpose.');
    if (!validDate(date) || date < schoolToday() || !validTime(startTime) || !validTime(endTime) || startTime >= endTime ||
      Number(startTime.slice(3, 5)) % 15 !== 0 || Number(endTime.slice(3, 5)) % 15 !== 0 ||
      (date === schoolToday() && startTime <= schoolTime())) {
      return setError('Choose a future date and a valid 15-minute time range.');
    }
    if (className && !classes.some(item => item.name === className)) return setError('Select a valid class.');
    if (teacherId && !teachers.some(item => item.id === teacherId)) return setError('Select a valid teacher.');
    if (conflict) return setError(conflict);
    setSaving(true);
    try {
      await api.createResourceBooking({
        resource, purpose: purpose.trim(), booking_date: date, start_time: startTime, end_time: endTime,
        class_name: className, teacher_id: teacherId || undefined,
      });
      setPurpose('');
      setMessage('Booking saved and shared with the school.');
      await load();
    } catch (err: any) {
      setError(err.message || 'Unable to save booking.');
    } finally {
      setSaving(false);
    }
  };

  const cancel = async (booking: ResourceBooking) => {
    if (saving || busyId) return;
    setBusyId(booking.booking_id);
    setError('');
    setMessage('');
    try {
      await api.cancelResourceBooking(booking.booking_id);
      setMessage('Booking cancelled. Its time slot is now available.');
      await load();
    } catch (err: any) {
      setError(err.message || 'Unable to cancel booking.');
    } finally {
      setBusyId(null);
    }
  };

  const activeBookings = bookings.filter(item => item.status === 'Booked');
  const orderedBookings = [...bookings].sort((a, b) => a.booking_date.localeCompare(b.booking_date) || a.start_time.localeCompare(b.start_time));

  return (
    <div className="space-y-6">
      {user?.role !== 'admin' && user?.role !== 'super_admin' && <section role="alert" className="rounded-xl border bg-white p-6 text-sm text-neutral-600">You do not have permission to manage classroom and resource bookings.</section>}
      {(user?.role === 'admin' || user?.role === 'super_admin') && <>
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-neutral-900">Classroom & Resource Booking</h2>
          <p className="mt-1 text-xs text-neutral-500">Save shared school spaces and equipment bookings, with server-enforced timetable and overlap checks.</p>
        </div>
        {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
        {message && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700">{message}</p>}
        <div className="grid grid-cols-1 xl:grid-cols-5 gap-4">
          <form onSubmit={submit} className="xl:col-span-3 rounded-2xl border border-neutral-200 bg-white p-4 sm:p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-bold text-neutral-900"><DoorOpen className="w-4 h-4 text-emerald-700" /> New booking</div>
            <div className="space-y-1.5">
              <label htmlFor="resource-booking-resource" className="text-xs font-semibold text-neutral-700">Room or resource</label>
              <select id="resource-booking-resource" value={resource} onChange={e => { setResource(e.target.value); setMessage(''); setError(''); }} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm bg-white">
                {RESOURCES.map(item => <option key={item} value={item}>{item}</option>)}
                {timetable.map(item => item.room).filter((room, index, all) => room && all.indexOf(room) === index && !RESOURCES.includes(room)).map(room => <option key={room} value={room}>{room}</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="resource-booking-purpose" className="text-xs font-semibold text-neutral-700">Booking purpose</label>
              <input id="resource-booking-purpose" required value={purpose} onChange={e => { setPurpose(e.target.value); setMessage(''); setError(''); }} maxLength={120} placeholder="e.g. Chemistry practical session" className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5"><label htmlFor="resource-booking-date" className="text-xs font-semibold text-neutral-700">Date</label><input id="resource-booking-date" type="date" min={schoolToday()} value={date} onChange={e => { setDate(e.target.value); setMessage(''); setError(''); }} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm" /></div>
              <div className="space-y-1.5"><label htmlFor="resource-booking-start" className="text-xs font-semibold text-neutral-700">Start time</label><input id="resource-booking-start" type="time" step="900" value={startTime} onChange={e => { setStartTime(e.target.value); setMessage(''); setError(''); }} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm" /></div>
              <div className="space-y-1.5"><label htmlFor="resource-booking-end" className="text-xs font-semibold text-neutral-700">End time</label><input id="resource-booking-end" type="time" step="900" value={endTime} onChange={e => { setEndTime(e.target.value); setMessage(''); setError(''); }} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm" /></div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5"><label htmlFor="resource-booking-class" className="text-xs font-semibold text-neutral-700">Class (optional)</label><select id="resource-booking-class" value={className} onChange={e => { setClassName(e.target.value); setMessage(''); setError(''); }} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm bg-white"><option value="">Select class</option>{classes.map(item => <option key={item.id} value={item.name}>{item.name}</option>)}</select></div>
              <div className="space-y-1.5"><label htmlFor="resource-booking-teacher" className="text-xs font-semibold text-neutral-700">Responsible teacher (optional)</label><select id="resource-booking-teacher" value={teacherId} onChange={e => { setTeacherId(e.target.value); setMessage(''); setError(''); }} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm bg-white"><option value="">Select teacher</option>{teachers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></div>
            </div>
            {conflict && <div role="alert" className="flex gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"><AlertTriangle className="w-4 h-4 shrink-0" />{conflict}</div>}
            <button type="submit" disabled={saving || loading || Boolean(conflict) || !purpose.trim() || !date || startTime >= endTime} className="w-full rounded-xl bg-neutral-950 px-4 py-3 text-xs font-semibold text-white hover:bg-neutral-800 disabled:opacity-40">{saving ? 'Saving booking…' : 'Save booking'}</button>
          </form>
          <aside className="xl:col-span-2 rounded-2xl border border-neutral-200 bg-white p-4 sm:p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-bold text-neutral-900"><CalendarDays className="w-4 h-4 text-emerald-700" /> Availability checks</div>
            <div className="rounded-xl bg-neutral-50 border border-neutral-200 p-3"><p className="text-[11px] text-neutral-500">Selected day</p><p className="mt-1 text-sm font-semibold text-neutral-900">{dayName || '—'} · {date || 'No date selected'}</p></div>
            <div className="rounded-xl bg-neutral-50 border border-neutral-200 p-3"><p className="text-[11px] text-neutral-500">Existing timetable entries</p><p className="mt-1 text-xl font-bold text-neutral-900">{timetable.filter(item => item.day === dayName).length}</p></div>
            <div className="rounded-xl bg-neutral-50 border border-neutral-200 p-3"><p className="text-[11px] text-neutral-500">Saved active bookings</p><p className="mt-1 text-xl font-bold text-neutral-900">{activeBookings.length}</p></div>
            <p className="text-[11px] text-neutral-500">The server checks existing timetable entries and saved bookings, including overlapping requests made by other administrators.</p>
          </aside>
        </div>
        <section className="rounded-2xl border border-neutral-200 bg-white overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-neutral-100 p-4 sm:p-5">
            <div><h3 className="text-sm font-bold text-neutral-900">Saved bookings</h3><p className="mt-1 text-[11px] text-neutral-500">These bookings are stored centrally and visible to administrators.</p></div>
            <div className="flex items-center gap-2"><span className="rounded-full bg-neutral-100 px-2.5 py-1 text-xs font-semibold text-neutral-700">{bookings.length}</span><button type="button" onClick={() => void load()} disabled={loading || saving || Boolean(busyId)} className="rounded-lg border p-2 text-neutral-600 disabled:opacity-40" aria-label="Refresh bookings"><RefreshCw className={'h-4 w-4 ' + (loading ? 'animate-spin' : '')} /></button></div>
          </div>
          {loading ? <div className="p-8 text-center text-sm text-neutral-500">Loading saved bookings…</div> : orderedBookings.length ? <div className="divide-y divide-neutral-100">{orderedBookings.map(item => <div key={item.booking_id} className="flex items-start justify-between gap-3 p-4"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><p className="text-sm font-semibold text-neutral-900">{item.resource}</p><span className={'rounded-full px-2 py-0.5 text-[10px] font-bold ' + (item.status === 'Booked' ? 'bg-emerald-50 text-emerald-700' : 'bg-neutral-100 text-neutral-500')}>{item.status}</span></div><p className="mt-1 text-xs text-neutral-600">{item.purpose}</p><p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-neutral-500"><span className="inline-flex items-center gap-1"><CalendarDays className="w-3 h-3" />{formatDate(item.booking_date)}</span><span className="inline-flex items-center gap-1"><Clock3 className="w-3 h-3" />{item.start_time}–{item.end_time}</span>{item.class_name && <span>{item.class_name}</span>}{item.teacher_name && <span>{item.teacher_name}</span>}</p></div>{item.status === 'Booked' ? <button type="button" aria-label={'Cancel ' + item.resource + ' booking'} onClick={() => void cancel(item)} disabled={saving || Boolean(busyId)} className="rounded-lg p-2 text-neutral-500 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40">{busyId === item.booking_id ? '…' : <Trash2 className="w-4 h-4" />}</button> : null}</div>)}</div> : <div className="p-8 text-center"><CheckCircle2 className="mx-auto mb-2 h-7 w-7 text-neutral-300" /><p className="text-sm font-semibold text-neutral-700">No bookings saved yet</p><p className="mt-1 text-xs text-neutral-500">Add a room or resource booking to begin.</p></div>}
        </section>
      </>}
    </div>
  );
};
