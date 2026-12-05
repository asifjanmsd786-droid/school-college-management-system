import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { Plus, Search, RefreshCw, RotateCcw, Archive, Library, AlertCircle, Pencil } from 'lucide-react';
import { api } from '../services/api';
import type { LibraryBook, LibraryLoan, Student } from '../types';

const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const dateAfterDays=(days:number)=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Karachi',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(Date.now()+days*86400000));

export const AdminLibraryManagement: React.FC = () => {
  const {user}=useAuth();
  const [tab, setTab] = useState<'catalogue' | 'issues'>('catalogue');
  const [books, setBooks] = useState<LibraryBook[]>([]);
  const [loans, setLoans] = useState<LibraryLoan[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showBookForm, setShowBookForm] = useState(false);
  const [editingBookId, setEditingBookId] = useState<string | null>(null);
  const [loanSearch, setLoanSearch] = useState('');
  const [loanStatusFilter, setLoanStatusFilter] = useState<'All' | 'Issued' | 'Overdue' | 'Returned'>('All');
  const [showIssueForm, setShowIssueForm] = useState(false);
  const [bookForm, setBookForm] = useState({ title: '', author: '', category: 'General', isbn: '', publisher: '', shelf_location: '', total_copies: 1 });
  const [issueForm, setIssueForm] = useState({ book_id: '', student_id: '', due_date: dateAfterDays(14) });

  const loadVersion=useRef(0);
  const load=useCallback(async()=>{
    const version=++loadVersion.current;setLoading(true);setError('');
    try{const [bookRows,loanRows,studentRows]=await Promise.all([api.getLibraryBooks(),api.getLibraryLoans(),api.getStudents()]);if(version===loadVersion.current){setBooks(bookRows);setLoans(loanRows);setStudents(studentRows);}}
    catch(e:any){if(version===loadVersion.current)setError(e?.message||'Library records could not be loaded.');}
    finally{if(version===loadVersion.current)setLoading(false);}
  },[user?.id]);
  useEffect(()=>{setBooks([]);setLoans([]);setStudents([]);void load();return()=>{loadVersion.current+=1;};},[load]);

  const filteredBooks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return books.filter(book => !q || [book.title, book.author, book.isbn, book.category, book.shelf_location].some(v => String(v || '').toLowerCase().includes(q)));
  }, [books, search]);
  const activeLoans = loans.filter(loan => loan.status === 'Issued');
  const filteredLoans = useMemo(() => loans.filter(loan => {
    const q = loanSearch.trim().toLowerCase();
    const overdue = loan.status === 'Issued' && loan.due_date < today();
    const matchesStatus = loanStatusFilter === 'All' || (loanStatusFilter === 'Overdue' ? overdue : loanStatusFilter === 'Issued' ? loan.status === 'Issued' && !overdue : loan.status === 'Returned');
    const matchesText = !q || [loan.book_title, loan.student_name, loan.admission_no, loan.class_name, loan.section].some(value => String(value || '').toLowerCase().includes(q));
    return matchesStatus && matchesText;
  }), [loans, loanSearch, loanStatusFilter]);
  const activeStudents = students.filter(student => student.academic_status === 'Active');
  const overdueCount = activeLoans.filter(loan => loan.due_date < today()).length;

  const submitBook = async (event: React.FormEvent) => {
    event.preventDefault(); setSaving(true); setError(''); setNotice('');
    try {
      if (editingBookId) { await api.updateLibraryBook(editingBookId, bookForm); setNotice('Book details updated successfully.'); }
      else { await api.createLibraryBook(bookForm); setNotice('Book added to the library catalogue.'); }
      setBookForm({ title: '', author: '', category: 'General', isbn: '', publisher: '', shelf_location: '', total_copies: 1 });
      setEditingBookId(null); setShowBookForm(false); await load();
    } catch (e: any) { setError(e?.message || 'Could not save book changes.'); }
    finally { setSaving(false); }
  };

  const submitIssue = async (event: React.FormEvent) => {
    event.preventDefault(); setSaving(true); setError(''); setNotice('');
    try {
      await api.issueLibraryBook(issueForm);
      setIssueForm({ book_id: '', student_id: '', due_date: dateAfterDays(14) });
      setShowIssueForm(false); setNotice('Book issued successfully.'); await load();
    } catch (e: any) { setError(e?.message || 'Could not issue book.'); }
    finally { setSaving(false); }
  };

  const returnBook = async (loan: LibraryLoan) => {
    if (!window.confirm(`Confirm return of "${loan.book_title}" from ${loan.student_name}?`)) return;
    setSaving(true); setError(''); setNotice('');
    try { const result = await api.returnLibraryBook(loan.id); setNotice(result.message); await load(); }
    catch (e: any) { setError(e?.message || 'Could not return book.'); }
    finally { setSaving(false); }
  };

  const editBook = (book: LibraryBook) => {
    setEditingBookId(book.id);
    setBookForm({ title: book.title, author: book.author, category: book.category, isbn: book.isbn || '', publisher: book.publisher || '', shelf_location: book.shelf_location || '', total_copies: book.total_copies });
    setShowBookForm(true); setTab('catalogue'); setError(''); setNotice('');
  };

  const archiveBook = async (book: LibraryBook) => {
    if (!window.confirm(`Archive "${book.title}" from the active catalogue?`)) return;
    setSaving(true); setError(''); setNotice('');
    try { const result = await api.archiveLibraryBook(book.id); setNotice(result.message); await load(); }
    catch (e: any) { setError(e?.message || 'Could not archive book.'); }
    finally { setSaving(false); }
  };

  const fieldClass = "w-full rounded-xl border border-neutral-200 bg-white px-3 py-2.5 text-sm text-neutral-900 outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-100";
  const labelClass = "mb-1.5 block text-xs font-semibold text-neutral-600";

  return <div className="space-y-6">
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div><div className="flex items-center gap-2"><Library className="h-6 w-6 text-emerald-800" /><h2 className="text-2xl font-bold text-neutral-900">Library Management</h2></div><p className="mt-1 text-sm text-neutral-500">Manage the catalogue, issue books to enrolled students and record returns.</p></div>
      <button onClick={() => void load()} disabled={loading || saving} className="inline-flex items-center justify-center gap-2 rounded-xl border border-neutral-200 bg-white px-4 py-2.5 text-sm font-semibold text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"><RefreshCw className="h-4 w-4" /> Refresh</button>
    </div>

    {error && <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}</div>}
    {notice && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}

    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <div className="rounded-2xl border border-neutral-200 bg-white p-4"><p className="text-xs text-neutral-500">Active titles</p><p className="mt-1 text-2xl font-bold">{books.length}</p></div>
      <div className="rounded-2xl border border-neutral-200 bg-white p-4"><p className="text-xs text-neutral-500">Books currently issued</p><p className="mt-1 text-2xl font-bold">{activeLoans.length}</p></div>
      <div className="rounded-2xl border border-neutral-200 bg-white p-4"><p className="text-xs text-neutral-500">Overdue returns</p><p className="mt-1 text-2xl font-bold text-rose-700">{overdueCount}</p></div>
    </div>

    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="inline-flex rounded-xl border border-neutral-200 bg-white p-1">
        <button onClick={() => setTab('catalogue')} className={`rounded-lg px-4 py-2 text-sm font-semibold ${tab === 'catalogue' ? 'bg-emerald-950 text-white' : 'text-neutral-600'}`}>Catalogue</button>
        <button onClick={() => setTab('issues')} className={`rounded-lg px-4 py-2 text-sm font-semibold ${tab === 'issues' ? 'bg-emerald-950 text-white' : 'text-neutral-600'}`}>Issue register</button>
      </div>
      <div className="flex flex-wrap gap-2">
        {tab === 'catalogue' ? <button onClick={() => { if (showBookForm) { setShowBookForm(false); setEditingBookId(null); } else { setEditingBookId(null); setBookForm({ title: '', author: '', category: 'General', isbn: '', publisher: '', shelf_location: '', total_copies: 1 }); setShowBookForm(true); } }} className="inline-flex items-center gap-2 rounded-xl bg-emerald-950 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-900"><Plus className="h-4 w-4" /> {editingBookId ? 'Cancel edit' : showBookForm ? 'Close form' : 'Add book'}</button> : <button onClick={() => setShowIssueForm(v => !v)} disabled={!books.some(b => b.available_copies > 0) || !activeStudents.length} className="inline-flex items-center gap-2 rounded-xl bg-emerald-950 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"><Plus className="h-4 w-4" /> Issue book</button>}
      </div>
    </div>

    {showBookForm && tab === 'catalogue' && <form onSubmit={submitBook} className="grid grid-cols-1 gap-3 rounded-2xl border border-neutral-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-3">
      <div><label className={labelClass}>Book title *</label><input className={fieldClass} required maxLength={180} value={bookForm.title} onChange={e => setBookForm(v => ({...v,title:e.target.value}))} /></div>
      <div><label className={labelClass}>Author *</label><input className={fieldClass} required maxLength={120} value={bookForm.author} onChange={e => setBookForm(v => ({...v,author:e.target.value}))} /></div>
      <div><label className={labelClass}>Category *</label><input className={fieldClass} required maxLength={80} value={bookForm.category} onChange={e => setBookForm(v => ({...v,category:e.target.value}))} /></div>
      <div><label className={labelClass}>ISBN</label><input className={fieldClass} maxLength={40} value={bookForm.isbn} onChange={e => setBookForm(v => ({...v,isbn:e.target.value}))} /></div>
      <div><label className={labelClass}>Publisher</label><input className={fieldClass} maxLength={120} value={bookForm.publisher} onChange={e => setBookForm(v => ({...v,publisher:e.target.value}))} /></div>
      <div><label className={labelClass}>Shelf / Rack</label><input className={fieldClass} maxLength={60} value={bookForm.shelf_location} onChange={e => setBookForm(v => ({...v,shelf_location:e.target.value}))} /></div>
      <div><label className={labelClass}>Total copies *</label><input className={fieldClass} type="number" min="1" max="100000" required value={bookForm.total_copies} onChange={e => setBookForm(v => ({...v,total_copies:Number(e.target.value)}))} /></div>
      <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-3"><button disabled={saving} className="rounded-xl bg-emerald-950 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Saving...' : editingBookId ? 'Update book' : 'Save book'}</button><button type="button" onClick={() => { setShowBookForm(false); setEditingBookId(null); }} className="rounded-xl border border-neutral-200 px-4 py-2.5 text-sm font-semibold">Cancel</button></div>
    </form>}

    {showIssueForm && tab === 'issues' && <form onSubmit={submitIssue} className="grid grid-cols-1 gap-3 rounded-2xl border border-neutral-200 bg-white p-4 sm:grid-cols-3">
      <div className="sm:col-span-1"><label className={labelClass}>Available book *</label><select className={fieldClass} required value={issueForm.book_id} onChange={e => setIssueForm(v => ({...v,book_id:e.target.value}))}><option value="">Select book</option>{books.filter(b => b.available_copies > 0).map(b => <option key={b.id} value={b.id}>{b.title} — {b.available_copies} available</option>)}</select></div>
      <div><label className={labelClass}>Student *</label><select className={fieldClass} required value={issueForm.student_id} onChange={e => setIssueForm(v => ({...v,student_id:e.target.value}))}><option value="">Select enrolled student</option>{activeStudents.map(s => <option key={s.id} value={s.id}>{s.full_name} · {s.class_name} · {s.roll_no}</option>)}</select></div>
      <div><label className={labelClass}>Due date *</label><input className={fieldClass} type="date" min={today()} required value={issueForm.due_date} onChange={e => setIssueForm(v => ({...v,due_date:e.target.value}))} /></div>
      <div className="flex items-end gap-2 sm:col-span-3"><button disabled={saving} className="rounded-xl bg-emerald-950 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Processing...' : 'Confirm issue'}</button><button type="button" onClick={() => setShowIssueForm(false)} className="rounded-xl border border-neutral-200 px-4 py-2.5 text-sm font-semibold">Cancel</button></div>
    </form>}

    {tab === 'catalogue' && <div className="overflow-hidden rounded-2xl border border-neutral-200 bg-white">
      <div className="flex flex-col gap-3 border-b border-neutral-100 p-4 sm:flex-row sm:items-center sm:justify-between"><h3 className="font-bold text-neutral-900">Book catalogue</h3><div className="relative w-full sm:max-w-xs"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-400" /><input className={`${fieldClass} pl-9`} placeholder="Search title, author, ISBN..." value={search} onChange={e => setSearch(e.target.value)} /></div></div>
      {loading ? <p className="p-6 text-sm text-neutral-500">Loading catalogue...</p> : filteredBooks.length === 0 ? <p className="p-6 text-sm text-neutral-500">No books found. Add your first catalogue record.</p> : <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-sm"><thead className="bg-neutral-50 text-xs uppercase text-neutral-500"><tr><th className="p-3">Book</th><th className="p-3">Category</th><th className="p-3">ISBN</th><th className="p-3">Shelf</th><th className="p-3">Stock</th><th className="p-3">Action</th></tr></thead><tbody className="divide-y divide-neutral-100">{filteredBooks.map(book => <tr key={book.id}><td className="p-3"><p className="font-semibold text-neutral-900">{book.title}</p><p className="text-xs text-neutral-500">{book.author}{book.publisher ? ` · ${book.publisher}` : ''}</p></td><td className="p-3">{book.category}</td><td className="p-3">{book.isbn || '—'}</td><td className="p-3">{book.shelf_location || '—'}</td><td className="p-3"><span className="font-semibold">{book.available_copies}</span> / {book.total_copies}</td><td className="p-3"><button onClick={() => editBook(book)} disabled={saving} className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs font-semibold text-neutral-700 disabled:opacity-40"><Pencil className="h-3.5 w-3.5" /> Edit</button><button onClick={() => void archiveBook(book)} disabled={saving || book.available_copies !== book.total_copies} title={book.available_copies !== book.total_copies ? 'Return all copies before archiving' : 'Archive book'} className="inline-flex items-center gap-1 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs font-semibold text-neutral-600 disabled:opacity-40"><Archive className="h-3.5 w-3.5" /> Archive</button></td></tr>)}</tbody></table></div>}
    </div>}

    {tab === 'issues' && <div className="overflow-hidden rounded-2xl border border-neutral-200 bg-white"><div className="border-b border-neutral-100 p-4 space-y-3"><div><h3 className="font-bold text-neutral-900">Book issue register</h3><p className="mt-1 text-xs text-neutral-500">Active, overdue and returned books. Stock changes are recorded with every issue and return.</p></div><div className="flex flex-col gap-2 sm:flex-row"><input className={fieldClass} placeholder="Search book, student or admission no..." value={loanSearch} onChange={e => setLoanSearch(e.target.value)} /><select className={fieldClass} value={loanStatusFilter} onChange={e => setLoanStatusFilter(e.target.value as typeof loanStatusFilter)}><option value="All">All records</option><option value="Issued">Issued (not overdue)</option><option value="Overdue">Overdue</option><option value="Returned">Returned</option></select></div></div>
      {loading ? <p className="p-6 text-sm text-neutral-500">Loading issue register...</p> : filteredLoans.length === 0 ? <p className="p-6 text-sm text-neutral-500">{loans.length === 0 ? 'No issue records yet.' : 'No records match your search or status filter.'}</p> : <div className="overflow-x-auto"><table className="w-full min-w-[850px] text-left text-sm"><thead className="bg-neutral-50 text-xs uppercase text-neutral-500"><tr><th className="p-3">Book</th><th className="p-3">Student</th><th className="p-3">Class</th><th className="p-3">Issued</th><th className="p-3">Due</th><th className="p-3">Status</th><th className="p-3">Action</th></tr></thead><tbody className="divide-y divide-neutral-100">{filteredLoans.map(loan => {const overdue = loan.status === 'Issued' && loan.due_date < today(); return <tr key={loan.id}><td className="p-3 font-semibold">{loan.book_title}</td><td className="p-3">{loan.student_name}<p className="text-xs text-neutral-500">{loan.admission_no}</p></td><td className="p-3">{loan.class_name} {loan.section}</td><td className="p-3">{loan.issued_at}</td><td className="p-3">{loan.due_date}</td><td className="p-3"><span className={`rounded-full px-2 py-1 text-xs font-semibold ${loan.status === 'Returned' ? 'bg-neutral-100 text-neutral-600' : overdue ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-700'}`}>{loan.status === 'Returned' ? 'Returned' : overdue ? 'Overdue' : 'Issued'}</span></td><td className="p-3">{loan.status === 'Issued' ? <button onClick={() => void returnBook(loan)} disabled={saving} className="inline-flex items-center gap-1 rounded-lg bg-emerald-950 px-2.5 py-1.5 text-xs font-semibold text-white disabled:opacity-50"><RotateCcw className="h-3.5 w-3.5" /> Return</button> : <span className="text-xs text-neutral-400">Completed</span>}</td></tr>})}</tbody></table></div>}
    </div>}
    <p className="text-xs text-neutral-400">Library records are stored in MongoDB. Only administrators can manage the catalogue and circulation register.</p>
  </div>;
};
