import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BookOpen, Bus, RefreshCw, Plus, RotateCcw, UserRound, MapPin, CheckCircle2 } from 'lucide-react';
import { api } from '../services/api';
import type { Student } from '../types';
import { loadAllActiveStudents } from '../services/studentDirectory';

type LibraryBook = {
  book_id: string; id: string; title: string; author: string; category: string;
  isbn: string; publisher: string; shelf_location: string; total_copies: number;
  available_copies: number; active: boolean;
};
type LibraryLoan = {
  loan_id: string; id: string; book_id: string; book_title: string; student_id: string;
  student_name: string; admission_no: string; class_name: string; section: string;
  issued_at: string; due_date: string; returned_at?: string; status: 'Issued' | 'Returned';
  display_status: 'Issued' | 'Overdue' | 'Returned';
};
type Vehicle = {
  vehicle_id: string; registration_no: string; vehicle_type: string; capacity: number;
  driver_name: string; driver_phone: string; active: boolean;
};
type Route = {
  route_id: string; name: string; area: string; pickup_points: string[]; monthly_fee: number;
  vehicle_id: string; vehicle_label: string; active_assignments_count: number; active: boolean;
};
type Assignment = {
  assignment_id: string; student_id: string; student_name: string; admission_no: string;
  class_name: string; section: string; route_id: string; route_name: string;
  pickup_point: string; status: 'Active' | 'Inactive';
};
type TransportOverview = { vehicles: Vehicle[]; routes: Route[]; assignments: Assignment[] };
type Section = 'library' | 'transport';

const fieldClass = 'w-full rounded-xl border border-neutral-300 bg-white px-3 py-2.5 text-sm text-neutral-900 outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-100';
const buttonClass = 'inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50';

export const LibraryTransportManagement: React.FC = () => {
  const [section, setSection] = useState<Section>('library');
  const [books, setBooks] = useState<LibraryBook[]>([]);
  const [loans, setLoans] = useState<LibraryLoan[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [transport, setTransport] = useState<TransportOverview>({ vehicles: [], routes: [], assignments: [] });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [bookForm, setBookForm] = useState({ title: '', author: '', category: '', isbn: '', publisher: '', shelf_location: '', total_copies: '1' });
  const [editingBookId, setEditingBookId] = useState<string | null>(null);
  const [issueForm, setIssueForm] = useState({ book_id: '', student_id: '', due_date: '' });
  const [vehicleForm, setVehicleForm] = useState({ registration_no: '', vehicle_type: '', capacity: '20', driver_name: '', driver_phone: '' });
  const [editingVehicleId, setEditingVehicleId] = useState<string | null>(null);
  const [routeForm, setRouteForm] = useState({ name: '', area: '', vehicle_id: '', pickup_points: '', monthly_fee: '0' });
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null);
  const [assignmentForm, setAssignmentForm] = useState({ student_id: '', route_id: '', pickup_point: '' });

  const loadLibrary = useCallback(async () => {
    const [bookRows, loanRows] = await Promise.all([api.getLibraryBooks(), api.getLibraryLoans()]);
    setBooks(bookRows);
    setLoans(loanRows);
  }, []);

  const loadTransport = useCallback(async () => {
    setTransport(await api.getTransportOverview());
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [studentRows] = await Promise.all([
        loadAllActiveStudents(params => api.getStudents(params)),
        loadLibrary(),
        loadTransport(),
      ]);
      setStudents(studentRows);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to load module data.');
    } finally {
      setLoading(false);
    }
  }, [loadLibrary, loadTransport]);

  useEffect(() => { void refresh(); }, [refresh]);

  const activeStudents = useMemo(() => students.filter(student => student.academic_status === 'Active'), [students]);
  const activeRoutes = useMemo(() => transport.routes.filter(route => route.active), [transport.routes]);

  const runAction = async (action: () => Promise<unknown>, success: string, reload: () => Promise<void>): Promise<boolean> => {
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The operation could not be completed.');
      setSaving(false);
      return false;
    }

    setNotice(success);
    try {
      await reload();
    } catch (cause) {
      setError(cause instanceof Error
        ? `The change was saved, but the list could not refresh: ${cause.message}`
        : 'The change was saved, but the list could not refresh. Use Refresh before retrying.');
    } finally {
      setSaving(false);
    }
    return true;
  };

  const resetBookForm = () => {
    setEditingBookId(null);
    setBookForm({ title: '', author: '', category: '', isbn: '', publisher: '', shelf_location: '', total_copies: '1' });
  };

  const editBook = (book: LibraryBook) => {
    setEditingBookId(book.book_id);
    setBookForm({
      title: book.title,
      author: book.author,
      category: book.category,
      isbn: book.isbn || '',
      publisher: book.publisher || '',
      shelf_location: book.shelf_location || '',
      total_copies: String(book.total_copies),
    });
  };

  const saveBook = async (event: React.FormEvent) => {
    event.preventDefault();
    const data = { ...bookForm, total_copies: Number(bookForm.total_copies) };
    const saved = await runAction(
      () => editingBookId ? api.updateLibraryBook(editingBookId, data) : api.createLibraryBook(data),
      editingBookId ? 'Book details updated.' : 'Book added to the catalogue.',
      loadLibrary,
    );
    if (saved) resetBookForm();
  };

  const archiveBook = async (book: LibraryBook) => {
    const archived = await runAction(
      () => api.archiveLibraryBook(book.book_id),
      'Book archived from the active catalogue.',
      loadLibrary,
    );
    if (archived && editingBookId === book.book_id) resetBookForm();
  };

  const issueBook = async (event: React.FormEvent) => {
    event.preventDefault();
    const saved = await runAction(() => api.issueLibraryBook(issueForm), 'Book issued and stock updated.', loadLibrary);
    if (saved) setIssueForm({ book_id: '', student_id: '', due_date: '' });
  };

  const resetVehicleForm = () => {
    setEditingVehicleId(null);
    setVehicleForm({ registration_no: '', vehicle_type: '', capacity: '20', driver_name: '', driver_phone: '' });
  };

  const editVehicle = (vehicle: Vehicle) => {
    setEditingVehicleId(vehicle.vehicle_id);
    setVehicleForm({
      registration_no: vehicle.registration_no,
      vehicle_type: vehicle.vehicle_type,
      capacity: String(vehicle.capacity),
      driver_name: vehicle.driver_name,
      driver_phone: vehicle.driver_phone || '',
    });
  };

  const saveVehicle = async (event: React.FormEvent) => {
    event.preventDefault();
    const data = { ...vehicleForm, capacity: Number(vehicleForm.capacity) };
    const saved = await runAction(
      () => editingVehicleId ? api.updateTransportVehicle(editingVehicleId, data) : api.createTransportVehicle(data),
      editingVehicleId ? 'Vehicle details updated.' : 'Vehicle added.',
      loadTransport,
    );
    if (saved) resetVehicleForm();
  };

  const deactivateVehicle = async (vehicle: Vehicle) => {
    const deactivated = await runAction(
      () => api.deactivateTransportVehicle(vehicle.vehicle_id),
      'Vehicle deactivated. Historical records were retained.',
      loadTransport,
    );
    if (deactivated && editingVehicleId === vehicle.vehicle_id) resetVehicleForm();
  };

  const resetRouteForm = () => {
    setEditingRouteId(null);
    setRouteForm({ name: '', area: '', vehicle_id: '', pickup_points: '', monthly_fee: '0' });
  };

  const editRoute = (route: Route) => {
    setEditingRouteId(route.route_id);
    setRouteForm({
      name: route.name,
      area: route.area || '',
      vehicle_id: route.vehicle_id,
      pickup_points: route.pickup_points.join('\n'),
      monthly_fee: String(route.monthly_fee),
    });
  };

  const saveRoute = async (event: React.FormEvent) => {
    event.preventDefault();
    const pickup_points = routeForm.pickup_points.split(/[\n,]/).map(point => point.trim()).filter(Boolean);
    const data = { ...routeForm, monthly_fee: Number(routeForm.monthly_fee), pickup_points };
    const saved = await runAction(
      () => editingRouteId ? api.updateTransportRoute(editingRouteId, data) : api.createTransportRoute(data),
      editingRouteId ? 'Route details updated.' : 'Route created.',
      loadTransport,
    );
    if (saved) resetRouteForm();
  };

  const deactivateRoute = async (route: Route) => {
    const deactivated = await runAction(
      () => api.deactivateTransportRoute(route.route_id),
      'Route deactivated. Historical assignments were retained.',
      loadTransport,
    );
    if (deactivated && editingRouteId === route.route_id) resetRouteForm();
  };

  const assignTransport = async (event: React.FormEvent) => {
    event.preventDefault();
    const saved = await runAction(() => api.createTransportAssignment(assignmentForm), 'Student assigned to transport.', loadTransport);
    if (saved) setAssignmentForm({ student_id: '', route_id: '', pickup_point: '' });
  };

  const selectedRoute = activeRoutes.find(route => route.route_id === assignmentForm.route_id);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-2xl font-bold text-neutral-950">Library & Transport Management</h2>
          <p className="mt-1 text-sm text-neutral-500">Live MongoDB records with transaction-protected issue, return and assignment workflows.</p>
        </div>
        <button type="button" onClick={() => void refresh()} disabled={loading} className="inline-flex items-center justify-center gap-2 rounded-xl border border-neutral-300 bg-white px-4 py-2.5 text-sm font-semibold text-neutral-700">
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      <div className="flex flex-wrap gap-2 rounded-2xl border border-neutral-200 bg-white p-2">
        <button type="button" onClick={() => setSection('library')} className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold ${section === 'library' ? 'bg-emerald-950 text-white' : 'text-neutral-600 hover:bg-neutral-100'}`}>
          <BookOpen className="h-4 w-4" /> Library
        </button>
        <button type="button" onClick={() => setSection('transport')} className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold ${section === 'transport' ? 'bg-emerald-950 text-white' : 'text-neutral-600 hover:bg-neutral-100'}`}>
          <Bus className="h-4 w-4" /> Transport
        </button>
      </div>

      {error && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div>}
      {notice && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"><CheckCircle2 className="mr-2 inline h-4 w-4" />{notice}</div>}
      {loading && <p className="text-sm text-neutral-500">Loading live records…</p>}

      {section === 'library' && (
        <div className="space-y-6">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-2xl border border-neutral-200 bg-white p-4"><p className="text-xs text-neutral-500">Active books</p><p className="mt-1 text-2xl font-bold">{books.length}</p></div>
            <div className="rounded-2xl border border-neutral-200 bg-white p-4"><p className="text-xs text-neutral-500">Issued copies</p><p className="mt-1 text-2xl font-bold">{loans.filter(loan => loan.status === 'Issued').length}</p></div>
            <div className="rounded-2xl border border-neutral-200 bg-white p-4"><p className="text-xs text-neutral-500">Overdue issues</p><p className="mt-1 text-2xl font-bold text-rose-700">{loans.filter(loan => loan.display_status === 'Overdue').length}</p></div>
          </div>

          <div className="grid gap-6 xl:grid-cols-2">
            <form onSubmit={saveBook} className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-5">
              <h3 className="font-bold text-neutral-900">{editingBookId ? 'Edit book details' : 'Add a book'}</h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <input required aria-label="Book title" placeholder="Book title" className={fieldClass} value={bookForm.title} onChange={e => setBookForm({ ...bookForm, title: e.target.value })} />
                <input required aria-label="Author" placeholder="Author" className={fieldClass} value={bookForm.author} onChange={e => setBookForm({ ...bookForm, author: e.target.value })} />
                <input required aria-label="Category" placeholder="Category" className={fieldClass} value={bookForm.category} onChange={e => setBookForm({ ...bookForm, category: e.target.value })} />
                <input aria-label="ISBN" placeholder="ISBN (optional)" className={fieldClass} value={bookForm.isbn} onChange={e => setBookForm({ ...bookForm, isbn: e.target.value })} />
                <input aria-label="Publisher" placeholder="Publisher" className={fieldClass} value={bookForm.publisher} onChange={e => setBookForm({ ...bookForm, publisher: e.target.value })} />
                <input aria-label="Shelf location" placeholder="Shelf location" className={fieldClass} value={bookForm.shelf_location} onChange={e => setBookForm({ ...bookForm, shelf_location: e.target.value })} />
                <input required min="1" max="100000" type="number" aria-label="Total copies" placeholder="Total copies" className={fieldClass} value={bookForm.total_copies} onChange={e => setBookForm({ ...bookForm, total_copies: e.target.value })} />
              </div>
              <div className="flex flex-wrap gap-2"><button disabled={saving} className={buttonClass}><Plus className="h-4 w-4" /> {editingBookId ? 'Save changes' : 'Add book'}</button>{editingBookId && <button type="button" disabled={saving} onClick={resetBookForm} className="rounded-xl border border-neutral-300 px-4 py-2.5 text-sm font-semibold text-neutral-700">Cancel edit</button>}</div>
            </form>

            <form onSubmit={issueBook} className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-5">
              <h3 className="font-bold text-neutral-900">Issue a book</h3>
              <select required aria-label="Book" className={fieldClass} value={issueForm.book_id} onChange={e => setIssueForm({ ...issueForm, book_id: e.target.value })}>
                <option value="">Select available book</option>
                {books.filter(book => book.available_copies > 0).map(book => <option key={book.book_id} value={book.book_id}>{book.title} — {book.available_copies} available</option>)}
              </select>
              <select required aria-label="Student" className={fieldClass} value={issueForm.student_id} onChange={e => setIssueForm({ ...issueForm, student_id: e.target.value })}>
                <option value="">Select active student</option>
                {activeStudents.map(student => <option key={student.id} value={student.id}>{student.full_name} · {student.id}</option>)}
              </select>
              <input required type="date" aria-label="Due date" className={fieldClass} value={issueForm.due_date} onChange={e => setIssueForm({ ...issueForm, due_date: e.target.value })} />
              <button disabled={saving || books.every(book => book.available_copies < 1) || activeStudents.length === 0} className={buttonClass}><BookOpen className="h-4 w-4" /> Issue book</button>
              <p className="text-xs text-neutral-500">Student selection submits the official student record ID, not the MongoDB internal ID.</p>
            </form>
          </div>

          <div className="overflow-hidden rounded-2xl border border-neutral-200 bg-white">
            <div className="border-b border-neutral-200 px-5 py-4"><h3 className="font-bold">Book catalogue</h3></div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[650px] text-left text-sm">
                <thead className="bg-neutral-50 text-xs uppercase text-neutral-500"><tr><th className="px-4 py-3">Book</th><th className="px-4 py-3">Category</th><th className="px-4 py-3">ISBN</th><th className="px-4 py-3">Stock</th><th className="px-4 py-3">Actions</th></tr></thead>
                <tbody>{books.map(book => <tr key={book.book_id} className="border-t border-neutral-100"><td className="px-4 py-3"><p className="font-semibold">{book.title}</p><p className="text-xs text-neutral-500">{book.author}</p></td><td className="px-4 py-3">{book.category}</td><td className="px-4 py-3">{book.isbn || '—'}</td><td className="px-4 py-3 font-semibold">{book.available_copies} / {book.total_copies}</td><td className="px-4 py-3"><div className="flex items-center gap-2"><button type="button" disabled={saving} onClick={() => editBook(book)} className="rounded-lg border border-neutral-300 px-2.5 py-1.5 text-xs font-semibold text-neutral-700">Edit</button><button type="button" disabled={saving || book.available_copies !== book.total_copies} onClick={() => void archiveBook(book)} title={book.available_copies !== book.total_copies ? 'Return all issued copies before archiving.' : 'Archive book'} className="rounded-lg border border-rose-200 px-2.5 py-1.5 text-xs font-semibold text-rose-700 disabled:opacity-40">Archive</button></div></td></tr>)}</tbody>
              </table>
              {books.length === 0 && <p className="p-5 text-sm text-neutral-500">No books have been added yet.</p>}
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl border border-neutral-200 bg-white">
            <div className="border-b border-neutral-200 px-5 py-4"><h3 className="font-bold">Issue and return register</h3></div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[800px] text-left text-sm">
                <thead className="bg-neutral-50 text-xs uppercase text-neutral-500"><tr><th className="px-4 py-3">Student</th><th className="px-4 py-3">Book</th><th className="px-4 py-3">Issued</th><th className="px-4 py-3">Due</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Action</th></tr></thead>
                <tbody>{loans.map(loan => <tr key={loan.loan_id} className="border-t border-neutral-100"><td className="px-4 py-3"><p className="font-semibold">{loan.student_name}</p><p className="text-xs text-neutral-500">{loan.student_id}</p></td><td className="px-4 py-3">{loan.book_title}</td><td className="px-4 py-3">{loan.issued_at}</td><td className="px-4 py-3">{loan.due_date}</td><td className="px-4 py-3"><span className={loan.display_status === 'Overdue' ? 'font-semibold text-rose-700' : 'text-neutral-700'}>{loan.display_status}</span></td><td className="px-4 py-3">{loan.status === 'Issued' ? <button type="button" disabled={saving} onClick={() => void runAction(() => api.returnLibraryBook(loan.loan_id), 'Book returned and stock reconciled.', loadLibrary)} className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 px-3 py-1.5 text-xs font-semibold text-emerald-800"><RotateCcw className="h-3 w-3" /> Return</button> : <span className="text-xs text-neutral-400">Completed</span>}</td></tr>)}</tbody>
              </table>
              {loans.length === 0 && <p className="p-5 text-sm text-neutral-500">No issue records yet.</p>}
            </div>
          </div>
        </div>
      )}

      {section === 'transport' && (
        <div className="space-y-6">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-2xl border border-neutral-200 bg-white p-4"><p className="text-xs text-neutral-500">Active vehicles</p><p className="mt-1 text-2xl font-bold">{transport.vehicles.length}</p></div>
            <div className="rounded-2xl border border-neutral-200 bg-white p-4"><p className="text-xs text-neutral-500">Active routes</p><p className="mt-1 text-2xl font-bold">{transport.routes.length}</p></div>
            <div className="rounded-2xl border border-neutral-200 bg-white p-4"><p className="text-xs text-neutral-500">Active assignments</p><p className="mt-1 text-2xl font-bold">{transport.assignments.length}</p></div>
          </div>

          <div className="grid gap-6 xl:grid-cols-2">
            <form onSubmit={saveVehicle} className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-5">
              <h3 className="font-bold">{editingVehicleId ? 'Edit vehicle' : 'Add vehicle'}</h3>
              <input required aria-label="Registration number" placeholder="Registration number" className={fieldClass} value={vehicleForm.registration_no} onChange={e => setVehicleForm({ ...vehicleForm, registration_no: e.target.value })} />
              <input required aria-label="Vehicle type" placeholder="Vehicle type (e.g. Bus, Van)" className={fieldClass} value={vehicleForm.vehicle_type} onChange={e => setVehicleForm({ ...vehicleForm, vehicle_type: e.target.value })} />
              <div className="grid gap-3 sm:grid-cols-2">
                <input required type="number" min="1" max="200" aria-label="Capacity" placeholder="Capacity" className={fieldClass} value={vehicleForm.capacity} onChange={e => setVehicleForm({ ...vehicleForm, capacity: e.target.value })} />
                <input required aria-label="Driver name" placeholder="Driver name" className={fieldClass} value={vehicleForm.driver_name} onChange={e => setVehicleForm({ ...vehicleForm, driver_name: e.target.value })} />
              </div>
              <input aria-label="Driver phone" placeholder="Driver phone" className={fieldClass} value={vehicleForm.driver_phone} onChange={e => setVehicleForm({ ...vehicleForm, driver_phone: e.target.value })} />
              <div className="flex flex-wrap gap-2"><button disabled={saving} className={buttonClass}><Plus className="h-4 w-4" /> {editingVehicleId ? 'Save vehicle changes' : 'Save vehicle'}</button>{editingVehicleId && <button type="button" disabled={saving} onClick={resetVehicleForm} className="rounded-xl border border-neutral-300 px-4 py-2.5 text-sm font-semibold text-neutral-700">Cancel edit</button>}</div>
            </form>

            <form onSubmit={saveRoute} className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-5">
              <h3 className="font-bold">{editingRouteId ? 'Edit route' : 'Create route'}</h3>
              <input required aria-label="Route name" placeholder="Route name" className={fieldClass} value={routeForm.name} onChange={e => setRouteForm({ ...routeForm, name: e.target.value })} />
              <input aria-label="Area" placeholder="Area / locality" className={fieldClass} value={routeForm.area} onChange={e => setRouteForm({ ...routeForm, area: e.target.value })} />
              <select required aria-label="Vehicle" disabled={Boolean(editingRouteId && transport.routes.find(route => route.route_id === editingRouteId)?.active_assignments_count)} className={fieldClass} value={routeForm.vehicle_id} onChange={e => setRouteForm({ ...routeForm, vehicle_id: e.target.value })}>
                <option value="">Select vehicle</option>
                {transport.vehicles.map(vehicle => <option key={vehicle.vehicle_id} value={vehicle.vehicle_id}>{vehicle.registration_no} · capacity {vehicle.capacity}</option>)}
              </select>
              <textarea required aria-label="Pickup points" placeholder="Pickup points (one per line or comma separated)" className={fieldClass} rows={3} value={routeForm.pickup_points} onChange={e => setRouteForm({ ...routeForm, pickup_points: e.target.value })} />
              <input required type="number" min="0" aria-label="Monthly fee" placeholder="Monthly fee (PKR)" className={fieldClass} value={routeForm.monthly_fee} onChange={e => setRouteForm({ ...routeForm, monthly_fee: e.target.value })} />
              <div className="flex flex-wrap gap-2"><button disabled={saving || transport.vehicles.length === 0} className={buttonClass}><Plus className="h-4 w-4" /> {editingRouteId ? 'Save route changes' : 'Create route'}</button>{editingRouteId && <button type="button" disabled={saving} onClick={resetRouteForm} className="rounded-xl border border-neutral-300 px-4 py-2.5 text-sm font-semibold text-neutral-700">Cancel edit</button>}</div>
            </form>

            <form onSubmit={assignTransport} className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-5 xl:col-span-2">
              <h3 className="font-bold">Assign student to route</h3>
              <div className="grid gap-3 md:grid-cols-3">
                <select required aria-label="Student" className={fieldClass} value={assignmentForm.student_id} onChange={e => setAssignmentForm({ ...assignmentForm, student_id: e.target.value })}>
                  <option value="">Select active student</option>
                  {activeStudents.map(student => <option key={student.id} value={student.id}>{student.full_name} · {student.id}</option>)}
                </select>
                <select required aria-label="Route" className={fieldClass} value={assignmentForm.route_id} onChange={e => setAssignmentForm({ ...assignmentForm, route_id: e.target.value, pickup_point: '' })}>
                  <option value="">Select route</option>
                  {activeRoutes.map(route => <option key={route.route_id} value={route.route_id}>{route.name} · {route.vehicle_label}</option>)}
                </select>
                <select required aria-label="Pickup point" className={fieldClass} value={assignmentForm.pickup_point} onChange={e => setAssignmentForm({ ...assignmentForm, pickup_point: e.target.value })}>
                  <option value="">Select pickup point</option>
                  {(selectedRoute?.pickup_points || []).map(point => <option key={point} value={point}>{point}</option>)}
                </select>
              </div>
              <button disabled={saving || activeStudents.length === 0 || activeRoutes.length === 0} className={buttonClass}><UserRound className="h-4 w-4" /> Assign student</button>
            </form>
          </div>

          <div className="overflow-hidden rounded-2xl border border-neutral-200 bg-white">
            <div className="border-b border-neutral-200 px-5 py-4"><h3 className="font-bold">Vehicles and routes</h3></div>
            <div className="grid gap-4 p-5 md:grid-cols-2">
              {transport.vehicles.map(vehicle => {
                const assignedRoute = transport.routes.find(route => route.vehicle_id === vehicle.vehicle_id);
                return <div key={vehicle.vehicle_id} className="rounded-xl border border-neutral-200 p-4">
                  <div className="flex items-start justify-between gap-3"><div><p className="font-semibold">{vehicle.registration_no}</p><p className="text-xs text-neutral-500">{vehicle.vehicle_type} · {vehicle.driver_name}</p></div><span className="text-xs font-semibold text-neutral-700">{vehicle.capacity} seats</span></div>
                  <p className="mt-2 text-xs text-neutral-500">{vehicle.driver_phone || 'No driver phone'}{assignedRoute ? ` · Route: ${assignedRoute.name}` : ' · No active route'}</p>
                  <div className="mt-3 flex gap-2"><button type="button" disabled={saving} onClick={() => editVehicle(vehicle)} className="rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-semibold text-neutral-700">Edit</button><button type="button" disabled={saving || Boolean(assignedRoute)} title={assignedRoute ? 'Deactivate the active route first.' : 'Deactivate vehicle'} onClick={() => void deactivateVehicle(vehicle)} className="rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700 disabled:opacity-40">Deactivate</button></div>
                </div>;
              })}
              {transport.routes.map(route => {
                const vehicle = transport.vehicles.find(item => item.vehicle_id === route.vehicle_id);
                return <div key={route.route_id} className="rounded-xl border border-neutral-200 p-4">
                  <div className="flex items-start justify-between gap-3"><div><p className="font-semibold">{route.name}</p><p className="text-xs text-neutral-500">{route.area || 'Area not specified'}</p></div><span className="text-xs font-semibold text-emerald-800">{route.active_assignments_count} assigned</span></div>
                  <p className="mt-3 text-sm">{vehicle?.registration_no || route.vehicle_label} · {vehicle?.capacity || '—'} seats</p>
                  <p className="mt-1 flex items-center gap-1 text-xs text-neutral-500"><MapPin className="h-3 w-3" /> {route.pickup_points.join(' · ')}</p>
                  <p className="mt-2 text-sm font-semibold">PKR {route.monthly_fee.toLocaleString()} / month</p>
                  <div className="mt-3 flex gap-2"><button type="button" disabled={saving} onClick={() => editRoute(route)} className="rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-semibold text-neutral-700">Edit</button><button type="button" disabled={saving || route.active_assignments_count > 0} title={route.active_assignments_count > 0 ? 'Cancel active student assignments before deactivating.' : 'Deactivate route'} onClick={() => void deactivateRoute(route)} className="rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700 disabled:opacity-40">Deactivate</button></div>
                </div>;
              })}
              {transport.routes.length === 0 && <p className="text-sm text-neutral-500">No transport routes yet.</p>}
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl border border-neutral-200 bg-white">
            <div className="border-b border-neutral-200 px-5 py-4"><h3 className="font-bold">Student transport assignments</h3></div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead className="bg-neutral-50 text-xs uppercase text-neutral-500"><tr><th className="px-4 py-3">Student</th><th className="px-4 py-3">Class</th><th className="px-4 py-3">Route</th><th className="px-4 py-3">Pickup point</th><th className="px-4 py-3">Action</th></tr></thead>
                <tbody>{transport.assignments.map(assignment => <tr key={assignment.assignment_id} className="border-t border-neutral-100"><td className="px-4 py-3"><p className="font-semibold">{assignment.student_name}</p><p className="text-xs text-neutral-500">{assignment.student_id}</p></td><td className="px-4 py-3">{assignment.class_name} · {assignment.section}</td><td className="px-4 py-3">{assignment.route_name}</td><td className="px-4 py-3">{assignment.pickup_point}</td><td className="px-4 py-3"><button type="button" disabled={saving} onClick={() => void runAction(() => api.cancelTransportAssignment(assignment.assignment_id), 'Transport assignment cancelled.', loadTransport)} className="rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700">Cancel</button></td></tr>)}</tbody>
              </table>
              {transport.assignments.length === 0 && <p className="p-5 text-sm text-neutral-500">No active student assignments.</p>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
