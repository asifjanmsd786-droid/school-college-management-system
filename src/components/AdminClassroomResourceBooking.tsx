import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { CalendarDays, Clock3, DoorOpen, Trash2, AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { ClassItem, Teacher, TimetableEntry } from '../types';

interface AdminClassroomResourceBookingProps {
  timetable: TimetableEntry[];
  classes: ClassItem[];
  teachers: Teacher[];
}

interface BookingDraft {
  id: string;
  resource: string;
  purpose: string;
  date: string;
  start_time: string;
  end_time: string;
  class_name: string;
  teacher_name: string;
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
const schoolToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const schoolTime=()=>new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Karachi',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date());
const validDate=(value:string)=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const parsed=new Date(value+'T00:00:00Z');return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value;};
const validTime=(value:string)=>/^([01]\d|2[0-3]):[0-5]\d$/.test(value);

const overlaps = (startA: string, endA: string, startB: string, endB: string) =>
  startA < endB && startB < endA;

export const AdminClassroomResourceBooking: React.FC<AdminClassroomResourceBookingProps> = ({
  timetable,
  classes,
  teachers,
}) => {
  const {user}=useAuth();
  const [resource, setResource] = useState(RESOURCES[0]);
  const [purpose, setPurpose] = useState('');
  const [date, setDate] = useState(schoolToday);
  const [startTime, setStartTime] = useState('10:00');
  const [endTime, setEndTime] = useState('11:00');
  const [className, setClassName] = useState('');
  const [teacherName, setTeacherName] = useState('');
  const [bookings, setBookings] = useState<BookingDraft[]>([]);
  const [message, setMessage] = useState('');

  const dayName = validDate(date) ? DAY_NAMES[new Date(`${date}T12:00:00+05:00`).getUTCDay()] : '';
  useEffect(()=>{setBookings([]);setResource(RESOURCES[0]);setPurpose('');setDate(schoolToday());setStartTime('10:00');setEndTime('11:00');setClassName('');setTeacherName('');setMessage('');},[user?.id]);
  const conflict = useMemo(() => {
    if (!date || !startTime || !endTime || startTime >= endTime) return '';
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
    const localConflict = bookings.find(item =>
      item.date === date &&
      (item.resource === resource || (teacherName && item.teacher_name === teacherName)) &&
      overlaps(startTime, endTime, item.start_time, item.end_time)
    );
    if (localConflict) return localConflict.resource===resource
      ? `${resource} already has a booking from ${localConflict.start_time} to ${localConflict.end_time} on this date.`
      : `${teacherName} already has another booking from ${localConflict.start_time} to ${localConflict.end_time} on this date.`;
    return '';
  }, [date, startTime, endTime, dayName, timetable, resource, teacherName, bookings]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    setMessage('');
    if (!purpose.trim()) return setMessage('Please enter the booking purpose.');
    if (!validDate(date) || date<schoolToday() || !validTime(startTime) || !validTime(endTime) || startTime >= endTime || (date===schoolToday()&&startTime<=schoolTime())) return setMessage('Please select a valid future date and time range.');
    if(bookings.length>=100)return setMessage('This planning session is limited to 100 bookings.');
    if(className&&!classes.some(item=>item.name===className))return setMessage('Select a valid class.');
    if(teacherName&&!teachers.some(item=>item.name===teacherName))return setMessage('Select a valid teacher.');
    if (conflict) return setMessage(conflict);
    setBookings(current => [...current, {
      id: `booking-${crypto.randomUUID()}`,
      resource,
      purpose: purpose.trim(),
      date,
      start_time: startTime,
      end_time: endTime,
      class_name: className,
      teacher_name: teacherName,
    }].sort((a, b) => a.date.localeCompare(b.date) || a.start_time.localeCompare(b.start_time)));
    setPurpose('');
    setMessage('Booking added to this planning session.');
  };

  return (
    <div className="space-y-6">
      {user?.role!=='admin'&&user?.role!=='super_admin'&&<section role="alert" className="rounded-xl border bg-white p-6 text-sm text-neutral-600">You do not have permission to plan classroom and resource bookings.</section>}
      {(user?.role==='admin'||user?.role==='super_admin')&&<>
      <div>
        <h2 className="text-xl sm:text-2xl font-bold text-neutral-900">Classroom & Resource Booking</h2>
        <p className="mt-1 text-xs text-neutral-500">Plan shared school spaces and equipment while checking existing timetable conflicts.</p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-5 gap-4">
        <form onSubmit={submit} className="xl:col-span-3 rounded-2xl border border-neutral-200 bg-white p-4 sm:p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-neutral-900"><DoorOpen className="w-4 h-4 text-emerald-700" /> New booking</div>
          <div className="space-y-1.5">
            <label htmlFor="resource-booking-resource" className="text-xs font-semibold text-neutral-700">Room or resource</label>
            <select id="resource-booking-resource" value={resource} onChange={e => {setResource(e.target.value);setMessage('');}} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm bg-white">
              {RESOURCES.map(item => <option key={item} value={item}>{item}</option>)}
              {timetable.map(item => item.room).filter((room, index, all) => room && all.indexOf(room) === index && !RESOURCES.includes(room)).map(room => <option key={room} value={room}>{room}</option>)}
            </select>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="resource-booking-purpose" className="text-xs font-semibold text-neutral-700">Booking purpose</label>
            <input id="resource-booking-purpose" value={purpose} onChange={e => {setPurpose(e.target.value);setMessage('');}} maxLength={120} placeholder="e.g. Chemistry practical session" className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5"><label htmlFor="resource-booking-date" className="text-xs font-semibold text-neutral-700">Date</label><input id="resource-booking-date" type="date" min={schoolToday()} value={date} onChange={e => {setDate(e.target.value);setMessage('');}} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm" /></div>
            <div className="space-y-1.5"><label htmlFor="resource-booking-start" className="text-xs font-semibold text-neutral-700">Start time</label><input id="resource-booking-start" type="time" value={startTime} onChange={e => {setStartTime(e.target.value);setMessage('');}} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm" /></div>
            <div className="space-y-1.5"><label htmlFor="resource-booking-end" className="text-xs font-semibold text-neutral-700">End time</label><input id="resource-booking-end" type="time" value={endTime} onChange={e => {setEndTime(e.target.value);setMessage('');}} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm" /></div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5"><label htmlFor="resource-booking-class" className="text-xs font-semibold text-neutral-700">Class (optional)</label><select id="resource-booking-class" value={className} onChange={e => {setClassName(e.target.value);setMessage('');}} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm bg-white"><option value="">Select class</option>{classes.map(item => <option key={item.id} value={item.name}>{item.name}</option>)}</select></div>
            <div className="space-y-1.5"><label htmlFor="resource-booking-teacher" className="text-xs font-semibold text-neutral-700">Responsible teacher (optional)</label><select id="resource-booking-teacher" value={teacherName} onChange={e => {setTeacherName(e.target.value);setMessage('');}} className="w-full rounded-xl border border-neutral-300 px-3 py-2.5 text-sm bg-white"><option value="">Select teacher</option>{teachers.map(item => <option key={item.id} value={item.name}>{item.name}</option>)}</select></div>
          </div>
          {conflict && <div role="alert" className="flex gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"><AlertTriangle className="w-4 h-4 shrink-0" />{conflict}</div>}
          {message && <p role="status" className="text-xs text-neutral-600">{message}</p>}
          <button type="submit" disabled={Boolean(conflict) || !purpose.trim() || !date || startTime >= endTime} className="w-full rounded-xl bg-neutral-950 px-4 py-3 text-xs font-semibold text-white hover:bg-neutral-800 disabled:opacity-40">Add booking to planner</button>
        </form>

        <aside className="xl:col-span-2 rounded-2xl border border-neutral-200 bg-white p-4 sm:p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold text-neutral-900"><CalendarDays className="w-4 h-4 text-emerald-700" /> Availability checks</div>
          <div className="rounded-xl bg-neutral-50 border border-neutral-200 p-3"><p className="text-[11px] text-neutral-500">Selected day</p><p className="mt-1 text-sm font-semibold text-neutral-900">{dayName || '—'} · {date || 'No date selected'}</p></div>
          <div className="rounded-xl bg-neutral-50 border border-neutral-200 p-3"><p className="text-[11px] text-neutral-500">Existing timetable entries</p><p className="mt-1 text-xl font-bold text-neutral-900">{timetable.filter(item => item.day === dayName).length}</p></div>
          <div className="rounded-xl bg-neutral-50 border border-neutral-200 p-3"><p className="text-[11px] text-neutral-500">Planner bookings</p><p className="mt-1 text-xl font-bold text-neutral-900">{bookings.length}</p></div>
          <p className="text-[11px] text-neutral-500">Conflict checks compare room and teacher time slots against the selected weekday's timetable and bookings in this session.</p>
        </aside>
      </div>

      <section className="rounded-2xl border border-neutral-200 bg-white overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-neutral-100 p-4 sm:p-5"><div><h3 className="text-sm font-bold text-neutral-900">Planned bookings</h3><p className="mt-1 text-[11px] text-neutral-500">Review or remove items from the current planning session.</p></div><span className="rounded-full bg-neutral-100 px-2.5 py-1 text-xs font-semibold text-neutral-700">{bookings.length}</span></div>
        {bookings.length ? <div className="divide-y divide-neutral-100">{bookings.map(item => <div key={item.id} className="flex items-start justify-between gap-3 p-4"><div className="min-w-0"><p className="text-sm font-semibold text-neutral-900">{item.resource}</p><p className="mt-1 text-xs text-neutral-600">{item.purpose}</p><p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-neutral-500"><span className="inline-flex items-center gap-1"><CalendarDays className="w-3 h-3" />{item.date}</span><span className="inline-flex items-center gap-1"><Clock3 className="w-3 h-3" />{item.start_time}–{item.end_time}</span>{item.class_name && <span>{item.class_name}</span>}{item.teacher_name && <span>{item.teacher_name}</span>}</p></div><button type="button" aria-label={`Remove ${item.resource} booking`} onClick={() => setBookings(current => current.filter(booking => booking.id !== item.id))} className="rounded-lg p-2 text-neutral-500 hover:bg-rose-50 hover:text-rose-700"><Trash2 className="w-4 h-4" /></button></div>)}</div> : <div className="p-8 text-center"><CheckCircle2 className="mx-auto mb-2 h-7 w-7 text-neutral-300" /><p className="text-sm font-semibold text-neutral-700">No bookings planned yet</p><p className="mt-1 text-xs text-neutral-500">Add a room or resource booking to see it here.</p></div>}
      </section>
      <p className="text-[11px] text-neutral-500">Planning preview only: bookings are held in this browser session and are not saved to the school database or shared with other users. Timetable conflict checks use the currently loaded timetable.</p>
      </>}
    </div>
  );
};
