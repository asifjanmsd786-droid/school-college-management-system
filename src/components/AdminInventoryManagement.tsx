import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { Archive, Plus, RefreshCw, Search, TrendingDown, TrendingUp } from 'lucide-react';
import { api } from '../services/api';
import type { InventoryItem, InventoryMovement } from '../types';

export const AdminInventoryManagement: React.FC = () => {
  const {user}=useAuth();
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [movements, setMovements] = useState<InventoryMovement[]>([]);
  const [movementPage, setMovementPage] = useState(1);
  const [movementTotal, setMovementTotal] = useState(0);
  const [movementLoading, setMovementLoading] = useState(false);
  const [movementFilter, setMovementFilter] = useState('');
  const movementLoadVersion = useRef(0);
  const movementPageSize = 20;
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showItemForm, setShowItemForm] = useState(false);
  const [movementItem, setMovementItem] = useState<InventoryItem | null>(null);
  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
  const [editForm, setEditForm] = useState({ name: '', category: '', unit: '', reorder_level: 0, location: '', description: '' });
  const [form, setForm] = useState({ name: '', category: 'Stationery', unit: 'pcs', quantity_on_hand: 0, reorder_level: 5, location: '', description: '' });
  const [movement, setMovement] = useState({ movement_type: 'Stock In' as 'Stock In' | 'Stock Out', quantity: 1, reason: '', reference: '' });

  const loadVersion=useRef(0);
  const load=useCallback(async()=>{
    const version=++loadVersion.current;
    const movementVersion=++movementLoadVersion.current;
    setLoading(true);setMovementLoading(true);setError('');
    try{
      const [rows,logs]=await Promise.all([api.getInventoryItems(),api.getInventoryMovements({item_id:movementFilter||undefined,page:1,limit:movementPageSize})]);
      if(version===loadVersion.current){setItems(rows);setLoading(false);}
      if(movementVersion===movementLoadVersion.current){setMovements(logs.items);setMovementPage(logs.page);setMovementTotal(logs.total);setMovementLoading(false);}
    }catch(e:any){
      if(version===loadVersion.current){setError(e?.message||'Unable to load inventory.');setLoading(false);}
      if(movementVersion===movementLoadVersion.current){setError(e?.message||'Unable to load stock movement history.');setMovementLoading(false);}
    }
  },[user?.id,movementFilter]);
  const loadMovementPage = async (page:number) => {
    const version=++movementLoadVersion.current;
    setMovementLoading(true);setError('');
    try {
      const result = await api.getInventoryMovements({ item_id:movementFilter||undefined,page, limit: movementPageSize });
      if(version===movementLoadVersion.current){setMovements(result.items);setMovementPage(result.page);setMovementTotal(result.total);}
    } catch (e:any) {
      if(version===movementLoadVersion.current)setError(e?.message || 'Unable to load stock movement history.');
    } finally {
      if(version===movementLoadVersion.current)setMovementLoading(false);
    }
  };
  useEffect(()=>{setItems([]);setMovements([]);setMovementPage(1);setMovementTotal(0);void load();return()=>{loadVersion.current+=1;};},[load]);
  const filtered = useMemo(() => { const q = search.trim().toLowerCase(); return items.filter(item => !q || [item.name, item.category, item.location].some(v => String(v || '').toLowerCase().includes(q))); }, [items, search]);
  const lowStock = items.filter(item => item.quantity_on_hand <= item.reorder_level);
  const totalUnits = items.reduce((sum, item) => sum + item.quantity_on_hand, 0);

  const saveItem = async (event: React.FormEvent) => {
    event.preventDefault(); setSaving(true); setError(''); setNotice('');
    try { await api.createInventoryItem(form); setShowItemForm(false); setForm({ name: '', category: 'Stationery', unit: 'pcs', quantity_on_hand: 0, reorder_level: 5, location: '', description: '' }); setNotice('Inventory item created.'); await load(); }
    catch (e: any) { setError(e?.message || 'Unable to create item.'); }
    finally { setSaving(false); }
  };
  const saveEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editingItem) return;
    setSaving(true); setError(''); setNotice('');
    try {
      await api.updateInventoryItem(editingItem.item_id, editForm);
      setEditingItem(null);
      setNotice('Inventory item details updated.');
      await load();
    } catch (e: any) {
      setError(e?.message || 'Unable to update item details.');
    } finally {
      setSaving(false);
    }
  };
  const beginEdit = (item: InventoryItem) => {
    setEditingItem(item);
    setEditForm({
      name: item.name,
      category: item.category,
      unit: item.unit,
      reorder_level: item.reorder_level,
      location: item.location || '',
      description: item.description || '',
    });
    setShowItemForm(false);
    setMovementItem(null);
  };

  const saveMovement = async (event: React.FormEvent) => {
    event.preventDefault(); if (!movementItem) return; setSaving(true); setError(''); setNotice('');
    try { await api.recordInventoryMovement(movementItem.item_id, movement); setMovementItem(null); setMovement({ movement_type: 'Stock In', quantity: 1, reason: '', reference: '' }); setNotice('Stock movement recorded.'); await load(); }
    catch (e: any) { setError(e?.message || 'Unable to record stock movement.'); }
    finally { setSaving(false); }
  };
  const archive = async (item: InventoryItem) => {
    if (!window.confirm('Archive ' + item.name + '? It will be hidden from active inventory but history will remain.')) return;
    setSaving(true); setError(''); setNotice('');
    try { await api.archiveInventoryItem(item.item_id); setNotice('Item archived.'); await load(); }
    catch (e: any) { setError(e?.message || 'Unable to archive item.'); }
    finally { setSaving(false); }
  };

  return <div className="space-y-6">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-bold text-neutral-900">School Inventory & Stock</h2><p className="text-sm text-neutral-500">Track stationery, laboratory supplies, sports equipment and other school assets.</p></div><div className="flex gap-2"><button onClick={() => void load()} disabled={loading} className="rounded-xl border border-neutral-200 px-3 py-2 text-xs font-semibold"><RefreshCw className="mr-1 inline h-3.5 w-3.5" />Refresh</button><button onClick={() => { setEditingItem(null); setMovementItem(null); setShowItemForm(v => !v); }} disabled={saving} className="rounded-xl bg-emerald-900 px-3 py-2 text-xs font-semibold text-white"><Plus className="mr-1 inline h-3.5 w-3.5" />Add Item</button></div></div>
    <div className="grid gap-3 sm:grid-cols-3"><div className="rounded-xl border bg-white p-4"><p className="text-xs text-neutral-500">Active items</p><p className="mt-1 text-2xl font-bold">{items.length}</p></div><div className="rounded-xl border bg-white p-4"><p className="text-xs text-neutral-500">Total units in stock</p><p className="mt-1 text-2xl font-bold">{totalUnits.toLocaleString()}</p></div><div className="rounded-xl border border-amber-200 bg-amber-50 p-4"><p className="text-xs text-amber-800">Low-stock items</p><p className="mt-1 text-2xl font-bold text-amber-900">{lowStock.length}</p></div></div>
    {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}{notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</p>}
    {showItemForm && <form onSubmit={saveItem} className="grid gap-3 rounded-xl border bg-white p-4 sm:grid-cols-2"><h3 className="font-bold sm:col-span-2">New inventory item</h3>
      <label className="text-xs font-semibold">Item name<input required maxLength={160} value={form.name} onChange={e => setForm({...form,name:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5 text-sm" /></label>
      <label className="text-xs font-semibold">Category<select value={form.category} onChange={e => setForm({...form,category:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5 text-sm">{['Stationery','Laboratory','Sports','Cleaning','Furniture','Electrical','IT Equipment','Other'].map(x => <option key={x}>{x}</option>)}</select></label>
      <label className="text-xs font-semibold">Unit<input required maxLength={30} value={form.unit} onChange={e => setForm({...form,unit:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5 text-sm" placeholder="pcs, boxes, litres" /></label>
      <label className="text-xs font-semibold">Opening stock<input type="number" min="0" step="1" value={form.quantity_on_hand} onChange={e => setForm({...form,quantity_on_hand:Number(e.target.value)})} className="mt-1 w-full rounded-lg border p-2.5 text-sm" /></label>
      <label className="text-xs font-semibold">Low-stock alert level<input type="number" min="0" step="1" value={form.reorder_level} onChange={e => setForm({...form,reorder_level:Number(e.target.value)})} className="mt-1 w-full rounded-lg border p-2.5 text-sm" /></label>
      <label className="text-xs font-semibold">Storage location<input maxLength={120} value={form.location} onChange={e => setForm({...form,location:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5 text-sm" /></label>
      <label className="text-xs font-semibold sm:col-span-2">Description<textarea maxLength={1000} value={form.description} onChange={e => setForm({...form,description:e.target.value})} rows={2} className="mt-1 w-full rounded-lg border p-2.5 text-sm" /></label>
      <div className="flex gap-2 sm:col-span-2"><button disabled={saving} className="rounded-lg bg-emerald-900 px-4 py-2 text-xs font-bold text-white">{saving?'Saving...':'Save item'}</button><button type="button" onClick={()=>setShowItemForm(false)} className="rounded-lg border px-4 py-2 text-xs">Cancel</button></div>
    </form>}
    {editingItem && <form onSubmit={saveEdit} className="grid gap-3 rounded-xl border border-sky-200 bg-sky-50 p-4 sm:grid-cols-2"><h3 className="font-bold sm:col-span-2">Edit item · {editingItem.name}</h3>
      <label className="text-xs font-semibold">Item name<input required maxLength={160} value={editForm.name} onChange={e => setEditForm({...editForm,name:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5 text-sm" /></label>
      <label className="text-xs font-semibold">Category<input required maxLength={80} value={editForm.category} onChange={e => setEditForm({...editForm,category:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5 text-sm" /></label>
      <label className="text-xs font-semibold">Unit<input required maxLength={30} value={editForm.unit} onChange={e => setEditForm({...editForm,unit:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5 text-sm" /></label>
      <label className="text-xs font-semibold">Low-stock alert level<input type="number" min="0" step="1" value={editForm.reorder_level} onChange={e => setEditForm({...editForm,reorder_level:Number(e.target.value)})} className="mt-1 w-full rounded-lg border p-2.5 text-sm" /></label>
      <label className="text-xs font-semibold">Storage location<input maxLength={120} value={editForm.location} onChange={e => setEditForm({...editForm,location:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5 text-sm" /></label>
      <label className="text-xs font-semibold sm:col-span-2">Description<textarea maxLength={1000} value={editForm.description} onChange={e => setEditForm({...editForm,description:e.target.value})} rows={2} className="mt-1 w-full rounded-lg border p-2.5 text-sm" /></label>
      <div className="flex gap-2 sm:col-span-2"><button disabled={saving} className="rounded-lg bg-sky-900 px-4 py-2 text-xs font-bold text-white">{saving?'Saving...':'Save changes'}</button><button type="button" onClick={()=>setEditingItem(null)} className="rounded-lg border px-4 py-2 text-xs">Cancel</button></div>
    </form>}
    {movementItem && <form onSubmit={saveMovement} className="grid gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 sm:grid-cols-2"><h3 className="font-bold sm:col-span-2">Record stock movement · {movementItem.name}</h3>
      <label className="text-xs font-semibold">Movement<select value={movement.movement_type} onChange={e=>setMovement({...movement,movement_type:e.target.value as 'Stock In'|'Stock Out'})} className="mt-1 w-full rounded-lg border p-2.5 text-sm"><option>Stock In</option><option>Stock Out</option></select></label>
      <label className="text-xs font-semibold">Quantity<input required type="number" min="1" step="1" value={movement.quantity} onChange={e=>setMovement({...movement,quantity:Number(e.target.value)})} className="mt-1 w-full rounded-lg border p-2.5 text-sm" /></label>
      <label className="text-xs font-semibold sm:col-span-2">Reason<input required maxLength={500} value={movement.reason} onChange={e=>setMovement({...movement,reason:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5 text-sm" placeholder="Purchase, issue to science lab, damaged stock..." /></label>
      <label className="text-xs font-semibold sm:col-span-2">Reference (optional)<input maxLength={120} value={movement.reference} onChange={e=>setMovement({...movement,reference:e.target.value})} className="mt-1 w-full rounded-lg border p-2.5 text-sm" /></label>
      <div className="flex gap-2 sm:col-span-2"><button disabled={saving} className="rounded-lg bg-emerald-900 px-4 py-2 text-xs font-bold text-white">{saving?'Saving...':'Save movement'}</button><button type="button" onClick={()=>setMovementItem(null)} className="rounded-lg border px-4 py-2 text-xs">Cancel</button></div>
    </form>}
    <div className="rounded-xl border bg-white p-4 space-y-3"><div className="flex items-center gap-2"><Search className="h-4 w-4 text-neutral-400"/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search inventory..." className="w-full bg-transparent text-sm outline-none"/></div>
      {loading?<p className="py-6 text-center text-sm text-neutral-500">Loading inventory...</p>:filtered.length===0?<p className="py-6 text-center text-sm text-neutral-500">No inventory items found.</p>:<div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-xs"><thead className="bg-neutral-50 text-neutral-600"><tr><th className="p-3">Item</th><th className="p-3">Category</th><th className="p-3">Stock</th><th className="p-3">Alert level</th><th className="p-3">Location</th><th className="p-3">Status</th><th className="p-3">Actions</th></tr></thead><tbody className="divide-y">{filtered.map(item=><tr key={item.item_id}><td className="p-3"><strong>{item.name}</strong><p className="text-neutral-400">{item.unit}</p></td><td className="p-3">{item.category}</td><td className="p-3 font-mono font-bold">{item.quantity_on_hand}</td><td className="p-3">{item.reorder_level}</td><td className="p-3">{item.location||'—'}</td><td className="p-3">{item.quantity_on_hand<=item.reorder_level?<span className="rounded-full bg-amber-50 px-2 py-1 text-amber-800">Low stock</span>:<span className="rounded-full bg-emerald-50 px-2 py-1 text-emerald-800">In stock</span>}</td><td className="p-3"><div className="flex gap-2"><button onClick={()=>beginEdit(item)} disabled={saving} className="rounded-lg border px-2.5 py-1.5 font-semibold">Edit</button><button onClick={()=>{setEditingItem(null);setShowItemForm(false);setMovement({movement_type:'Stock In',quantity:1,reason:'',reference:''});setMovementItem(item);}} disabled={saving} className="rounded-lg border px-2.5 py-1.5 font-semibold disabled:opacity-40">Stock ±</button><button onClick={()=>void archive(item)} disabled={saving || item.quantity_on_hand > 0} title={item.quantity_on_hand > 0 ? 'Record stock-out movements until the balance is zero before archiving' : 'Archive item'} className="rounded-lg border p-1.5 text-rose-700 disabled:opacity-40"><Archive className="h-3.5 w-3.5"/></button></div></td></tr>)}</tbody></table></div>}
    </div>
    <div className="rounded-xl border bg-white p-4 space-y-3"><div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="font-bold">Stock Movement History</h3><p className="text-xs text-neutral-500">Complete movement ledger, newest first · {movementTotal.toLocaleString()} records</p></div><div className="flex flex-wrap items-center gap-2"><label className="text-xs text-neutral-600">Filter item<select aria-label="Filter movement history by item" value={movementFilter} onChange={e=>{setMovementFilter(e.target.value);}} className="ml-2 rounded-lg border px-2 py-1.5 text-xs"><option value="">All inventory items</option>{items.map(item=><option key={item.item_id} value={item.item_id}>{item.name}</option>)}</select></label><span className="text-xs text-neutral-500">Page {movementPage} of {Math.max(1,Math.ceil(movementTotal/movementPageSize))}</span></div></div>{movementLoading?<p className="py-4 text-sm text-neutral-500">Loading movement history...</p>:movements.length===0?<p className="text-sm text-neutral-500">No stock movements recorded.</p>:<div className="space-y-2">{movements.map(m=><div key={m.movement_id} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 text-xs"><div className="flex items-center gap-2">{m.movement_type==='Stock In'?<TrendingUp className="h-4 w-4 text-emerald-700"/>:<TrendingDown className="h-4 w-4 text-rose-700"/>}<div><strong>{m.item_name}</strong><p className="text-neutral-500">{m.reason} · {m.performed_by_name}</p>{m.reference && <p className="text-neutral-400">Reference: {m.reference}</p>}<p className="text-neutral-400">{m.created_at ? new Date(m.created_at).toLocaleString() : 'Date unavailable'}</p></div></div><div className="text-right font-mono"><strong>{m.movement_type==='Stock In'?'+':'−'}{m.quantity}</strong><p className="text-neutral-400">Balance {m.balance_after}</p></div></div>)}</div>}<div className="flex items-center justify-between border-t pt-3"><p className="text-xs text-neutral-500">Showing {movementTotal===0?0:(movementPage-1)*movementPageSize+1}–{Math.min(movementPage*movementPageSize,movementTotal)} of {movementTotal}</p><div className="flex gap-2"><button type="button" disabled={movementLoading||movementPage<=1} onClick={()=>void loadMovementPage(movementPage-1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Previous</button><button type="button" disabled={movementLoading||movementPage*movementPageSize>=movementTotal} onClick={()=>void loadMovementPage(movementPage+1)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40">Next</button></div></div></div>
  </div>;
};
