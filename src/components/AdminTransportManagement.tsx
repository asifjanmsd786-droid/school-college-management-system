import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import type { Student, TransportOverview, TransportVehicle, TransportRoute } from '../types';

type VehicleForm = { registration_no: string; vehicle_type: string; capacity: string; driver_name: string; driver_phone: string };
type RouteForm = { name: string; area: string; vehicle_id: string; monthly_fee: string; pickup_points: string };

const emptyVehicle = (): VehicleForm => ({ registration_no: '', vehicle_type: 'Coaster', capacity: '20', driver_name: '', driver_phone: '' });
const emptyRoute = (): RouteForm => ({ name: '', area: '', vehicle_id: '', monthly_fee: '0', pickup_points: '' });

export const AdminTransportManagement: React.FC = () => {
  const { user } = useAuth();
  const [data, setData] = useState<TransportOverview>({ vehicles: [], routes: [], assignments: [] });
  const [students, setStudents] = useState<Student[]>([]);
  const [vehicle, setVehicle] = useState<VehicleForm>(emptyVehicle);
  const [route, setRoute] = useState<RouteForm>(emptyRoute);
  const [assignment, setAssignment] = useState({ student_id: '', route_id: '', pickup_point: '' });
  const [editingVehicleId, setEditingVehicleId] = useState<string | null>(null);
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const loadVersion = useRef(0);

  const refresh = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoading(true);
    setError('');
    try {
      const [overview, studentRows] = await Promise.all([api.getTransportOverview(), api.getStudents()]);
      if (version === loadVersion.current) {
        setData(overview);
        setStudents(studentRows.filter(student => student.academic_status === 'Active'));
      }
    } catch (e: any) {
      if (version === loadVersion.current) setError(e?.message || 'Unable to load transport records.');
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    setData({ vehicles: [], routes: [], assignments: [] });
    setStudents([]);
    void refresh();
    return () => { loadVersion.current += 1; };
  }, [refresh]);

  const selectedRoute = data.routes.find(item => item.route_id === assignment.route_id);
  const getVehicleOccupancy = (vehicleId: string) => data.routes
    .filter(route => route.vehicle_id === vehicleId)
    .reduce((total, route) => total + (route.active_assignments_count || 0), 0);
  const availableRoutes = data.routes.filter(route => {
    const vehicle = data.vehicles.find(item => item.vehicle_id === route.vehicle_id);
    return !!vehicle && getVehicleOccupancy(vehicle.vehicle_id) < vehicle.capacity;
  });
  const counts = useMemo(() => ({
    vehicles: data.vehicles.length,
    routes: data.routes.length,
    students: data.assignments.length,
  }), [data]);

  const submit = async (operation: () => Promise<unknown>, reset: () => void) => {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      await operation();
      reset();
      await refresh();
      setMessage('Changes saved successfully.');
    } catch (e: any) {
      setError(e?.message || 'Operation failed. No changes were saved.');
    } finally {
      setSaving(false);
    }
  };

  const startEditVehicle = (item: TransportVehicle) => {
    setEditingVehicleId(item.vehicle_id);
    setVehicle({
      registration_no: item.registration_no,
      vehicle_type: item.vehicle_type,
      capacity: String(item.capacity),
      driver_name: item.driver_name,
      driver_phone: item.driver_phone || '',
    });
    setEditingRouteId(null);
    setError('');
    setMessage('');
  };

  const startEditRoute = (item: TransportRoute) => {
    setEditingRouteId(item.route_id);
    setRoute({
      name: item.name,
      area: item.area || '',
      vehicle_id: item.vehicle_id,
      monthly_fee: String(item.monthly_fee),
      pickup_points: item.pickup_points.join(', '),
    });
    setEditingVehicleId(null);
    setError('');
    setMessage('');
  };

  const saveVehicle = (event: React.FormEvent) => {
    event.preventDefault();
    const payload = { ...vehicle, capacity: Number(vehicle.capacity) };
    void submit(
      () => editingVehicleId ? api.updateTransportVehicle(editingVehicleId, payload) : api.createTransportVehicle(payload),
      () => { setVehicle(emptyVehicle()); setEditingVehicleId(null); },
    );
  };

  const saveRoute = (event: React.FormEvent) => {
    event.preventDefault();
    const pickupPoints = route.pickup_points.split(',').map(value => value.trim()).filter(Boolean);
    const payload = { name: route.name, area: route.area, vehicle_id: route.vehicle_id, monthly_fee: Number(route.monthly_fee), pickup_points: pickupPoints };
    void submit(
      () => editingRouteId ? api.updateTransportRoute(editingRouteId, { name: payload.name, area: payload.area, monthly_fee: payload.monthly_fee, pickup_points: payload.pickup_points }) : api.createTransportRoute(payload),
      () => { setRoute(emptyRoute()); setEditingRouteId(null); },
    );
  };

  const archiveVehicle = (item: TransportVehicle) => {
    if (!window.confirm(`Archive vehicle ${item.registration_no}? All active routes using it must be archived first.`)) return;
    void submit(() => api.archiveTransportVehicle(item.vehicle_id), () => {});
  };

  const archiveRoute = (item: TransportRoute) => {
    if (!window.confirm(`Archive route ${item.name}? All active student assignments must be cancelled first.`)) return;
    void submit(() => api.archiveTransportRoute(item.route_id), () => {});
  };

  const cancelAssignment = (assignmentId: string, studentName: string) => {
    if (!window.confirm(`Cancel transport for ${studentName}?`)) return;
    void submit(() => api.cancelTransportAssignment(assignmentId), () => {});
  };

  const cancelVehicleEdit = () => { setVehicle(emptyVehicle()); setEditingVehicleId(null); };
  const cancelRouteEdit = () => { setRoute(emptyRoute()); setEditingRouteId(null); };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Transport Management</h2>
          <p className="mt-1 text-sm text-slate-500">Manage vehicles, shared route capacity, pickup points and student assignments.</p>
        </div>
        <button type="button" onClick={() => void refresh()} disabled={loading || saving} className="rounded-lg border px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50">Refresh records</button>
      </div>

      {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {message && <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700">{message}</div>}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {[
          ['Active vehicles', counts.vehicles],
          ['Active routes', counts.routes],
          ['Assigned students', counts.students],
        ].map(([label, value]) => (
          <div key={String(label)} className="rounded-xl border bg-white p-4">
            <div className="text-sm text-slate-500">{label}</div>
            <div className="mt-1 text-2xl font-bold text-slate-900">{value}</div>
          </div>
        ))}
      </div>

      {loading ? <div className="rounded-xl border bg-white p-8 text-center text-slate-500">Loading transport records…</div> : <>
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          <form className="space-y-3 rounded-xl border bg-white p-5" onSubmit={saveVehicle}>
            <div>
              <h3 className="text-lg font-semibold">{editingVehicleId ? 'Edit vehicle' : 'Add vehicle'}</h3>
              <p className="mt-1 text-xs text-slate-500">Capacity changes are checked against active assignments across all routes.</p>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="text-xs text-slate-600">Registration number *
                <input required maxLength={30} value={vehicle.registration_no} onChange={e => setVehicle(v => ({ ...v, registration_no: e.target.value }))} className="mt-1 w-full rounded-lg border p-2 text-sm" />
              </label>
              <label className="text-xs text-slate-600">Vehicle type *
                <input required maxLength={60} value={vehicle.vehicle_type} onChange={e => setVehicle(v => ({ ...v, vehicle_type: e.target.value }))} className="mt-1 w-full rounded-lg border p-2 text-sm" />
              </label>
              <label className="text-xs text-slate-600">Seat capacity *
                <input required type="number" min={1} max={200} step={1} value={vehicle.capacity} onChange={e => setVehicle(v => ({ ...v, capacity: e.target.value }))} className="mt-1 w-full rounded-lg border p-2 text-sm" />
              </label>
              <label className="text-xs text-slate-600">Driver name *
                <input required maxLength={100} value={vehicle.driver_name} onChange={e => setVehicle(v => ({ ...v, driver_name: e.target.value }))} className="mt-1 w-full rounded-lg border p-2 text-sm" />
              </label>
              <label className="text-xs text-slate-600 sm:col-span-2">Driver phone
                <input maxLength={30} value={vehicle.driver_phone} onChange={e => setVehicle(v => ({ ...v, driver_phone: e.target.value }))} className="mt-1 w-full rounded-lg border p-2 text-sm" />
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <button disabled={saving} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : editingVehicleId ? 'Update vehicle' : 'Save vehicle'}</button>
              {editingVehicleId && <button type="button" onClick={cancelVehicleEdit} className="rounded-lg border px-4 py-2 text-sm font-semibold">Cancel edit</button>}
            </div>
          </form>

          <form className="space-y-3 rounded-xl border bg-white p-5" onSubmit={saveRoute}>
            <div>
              <h3 className="text-lg font-semibold">{editingRouteId ? 'Edit route' : 'Create route'}</h3>
              <p className="mt-1 text-xs text-slate-500">A vehicle can serve multiple active routes; seat capacity is shared across all of them.</p>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="text-xs text-slate-600">Route name *
                <input required maxLength={100} value={route.name} onChange={e => setRoute(v => ({ ...v, name: e.target.value }))} className="mt-1 w-full rounded-lg border p-2 text-sm" />
              </label>
              <label className="text-xs text-slate-600">Area / locality
                <input maxLength={120} value={route.area} onChange={e => setRoute(v => ({ ...v, area: e.target.value }))} className="mt-1 w-full rounded-lg border p-2 text-sm" />
              </label>
              <label className="text-xs text-slate-600">Monthly fee (PKR) *
                <input required type="number" min={0} step="0.01" value={route.monthly_fee} onChange={e => setRoute(v => ({ ...v, monthly_fee: e.target.value }))} className="mt-1 w-full rounded-lg border p-2 text-sm" />
              </label>
              <label className="text-xs text-slate-600">Vehicle *
                <select required disabled={Boolean(editingRouteId)} value={route.vehicle_id} onChange={e => setRoute(v => ({ ...v, vehicle_id: e.target.value }))} className="mt-1 w-full rounded-lg border p-2 text-sm disabled:bg-slate-100">
                  <option value="">Select vehicle</option>
                  {data.vehicles.map(item => <option key={item.vehicle_id} value={item.vehicle_id}>{item.registration_no} · {item.capacity} seats</option>)}
                </select>
              </label>
              <label className="text-xs text-slate-600 sm:col-span-2">Pickup points (comma separated) *
                <input required maxLength={4000} value={route.pickup_points} onChange={e => setRoute(v => ({ ...v, pickup_points: e.target.value }))} className="mt-1 w-full rounded-lg border p-2 text-sm" placeholder="Main Chowk, Market, School Gate" />
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <button disabled={saving || (!editingRouteId && !data.vehicles.length)} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : editingRouteId ? 'Update route' : 'Save route'}</button>
              {editingRouteId && <button type="button" onClick={cancelRouteEdit} className="rounded-lg border px-4 py-2 text-sm font-semibold">Cancel edit</button>}
            </div>
          </form>
        </div>

        <form className="space-y-3 rounded-xl border bg-white p-5" onSubmit={e => { e.preventDefault(); void submit(() => api.assignTransportStudent(assignment), () => setAssignment({ student_id: '', route_id: '', pickup_point: '' })); }}>
          <h3 className="text-lg font-semibold">Assign student to route</h3>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <label className="text-xs text-slate-600">Active student *
              <select required value={assignment.student_id} onChange={e => setAssignment(v => ({ ...v, student_id: e.target.value }))} className="mt-1 w-full rounded-lg border p-2 text-sm">
                <option value="">Select student</option>
                {students.map(item => <option key={item.id} value={item.id}>{item.full_name} · {item.admission_no}</option>)}
              </select>
            </label>
            <label className="text-xs text-slate-600">Route *
              <select required value={assignment.route_id} onChange={e => setAssignment(v => ({ ...v, route_id: e.target.value, pickup_point: '' }))} className="mt-1 w-full rounded-lg border p-2 text-sm">
                <option value="">Select route</option>
                {availableRoutes.map(item => <option key={item.route_id} value={item.route_id}>{item.name} · {getVehicleOccupancy(item.vehicle_id)}/{data.vehicles.find(vehicle => vehicle.vehicle_id === item.vehicle_id)?.capacity || '—'} seats · PKR {item.monthly_fee}/month</option>)}
                {!availableRoutes.length && <option disabled value="">No routes have available seats</option>}
              </select>
            </label>
            <label className="text-xs text-slate-600">Pickup point *
              <select required value={assignment.pickup_point} onChange={e => setAssignment(v => ({ ...v, pickup_point: e.target.value }))} className="mt-1 w-full rounded-lg border p-2 text-sm">
                <option value="">Select pickup</option>
                {(selectedRoute?.pickup_points || []).map(point => <option key={point} value={point}>{point}</option>)}
              </select>
            </label>
          </div>
          <button disabled={saving || !availableRoutes.length || !students.length} className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Assign transport</button>
        </form>

        <section className="overflow-hidden rounded-xl border bg-white">
          <div className="border-b p-4 font-semibold">Vehicle register</div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="p-3">Vehicle</th><th className="p-3">Driver</th><th className="p-3">Seats</th><th className="p-3">Active routes</th><th className="p-3">Actions</th></tr></thead>
              <tbody>
                {data.vehicles.map(item => {
                  const activeRoutes = data.routes.filter(routeItem => routeItem.vehicle_id === item.vehicle_id);
                  const occupied = data.assignments.filter(row => activeRoutes.some(routeItem => routeItem.route_id === row.route_id)).length;
                  return <tr key={item.vehicle_id} className="border-t">
                    <td className="p-3"><div className="font-semibold">{item.registration_no}</div><div className="text-xs text-slate-500">{item.vehicle_type}</div></td>
                    <td className="p-3">{item.driver_name}<div className="text-xs text-slate-500">{item.driver_phone || 'No phone recorded'}</div></td>
                    <td className="p-3"><span className="font-semibold">{occupied}</span> / {item.capacity}</td>
                    <td className="p-3">{activeRoutes.length}</td>
                    <td className="p-3"><div className="flex gap-2"><button type="button" disabled={saving} onClick={() => startEditVehicle(item)} className="rounded-lg border px-2.5 py-1.5 text-xs font-semibold">Edit</button><button type="button" disabled={saving || activeRoutes.length > 0} title={activeRoutes.length ? 'Archive all active routes first' : 'Archive vehicle'} onClick={() => archiveVehicle(item)} className="rounded-lg border border-red-200 px-2.5 py-1.5 text-xs font-semibold text-red-700 disabled:opacity-40">Archive</button></div></td>
                  </tr>;
                })}
                {!data.vehicles.length && <tr><td colSpan={5} className="p-5 text-center text-slate-500">No active vehicles have been added.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>

        <section className="overflow-hidden rounded-xl border bg-white">
          <div className="border-b p-4 font-semibold">Route register and shared capacity</div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="p-3">Route / vehicle</th><th className="p-3">Driver</th><th className="p-3">Pickup points</th><th className="p-3">Occupancy</th><th className="p-3">Monthly fee</th><th className="p-3">Actions</th></tr></thead>
              <tbody>
                {data.routes.map(item => {
                  const vehicleItem = data.vehicles.find(value => value.vehicle_id === item.vehicle_id);
                  const vehicleRouteIds = data.routes.filter(routeItem => routeItem.vehicle_id === item.vehicle_id).map(routeItem => routeItem.route_id);
                  const sharedOccupied = data.assignments.filter(row => vehicleRouteIds.includes(row.route_id)).length;
                  const routeOccupied = data.assignments.filter(row => row.route_id === item.route_id).length;
                  return <tr key={item.route_id} className="border-t">
                    <td className="p-3"><div className="font-semibold">{item.name}</div><div className="text-xs text-slate-500">{vehicleItem?.registration_no || item.vehicle_label} · {vehicleItem?.capacity ?? '—'} seats</div><div className="text-xs text-slate-500">{item.area}</div></td>
                    <td className="p-3">{vehicleItem?.driver_name || '—'}<div className="text-xs text-slate-500">{vehicleItem?.driver_phone}</div></td>
                    <td className="p-3">{item.pickup_points.join(', ')}</td>
                    <td className="p-3"><span className="font-semibold">{sharedOccupied}</span> / {vehicleItem?.capacity ?? '—'} shared vehicle seats<div className="text-xs text-slate-500">{routeOccupied} assigned on this route</div></td>
                    <td className="p-3">PKR {item.monthly_fee.toLocaleString()}</td>
                    <td className="p-3"><div className="flex gap-2"><button type="button" disabled={saving} onClick={() => startEditRoute(item)} className="rounded-lg border px-2.5 py-1.5 text-xs font-semibold">Edit</button><button type="button" disabled={saving || routeOccupied > 0} title={routeOccupied ? 'Cancel active student assignments first' : 'Archive route'} onClick={() => archiveRoute(item)} className="rounded-lg border border-red-200 px-2.5 py-1.5 text-xs font-semibold text-red-700 disabled:opacity-40">Archive</button></div></td>
                  </tr>;
                })}
                {!data.routes.length && <tr><td colSpan={6} className="p-5 text-center text-slate-500">No active routes have been created.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>

        <section className="overflow-hidden rounded-xl border bg-white">
          <div className="border-b p-4"><h3 className="font-semibold">Student transport register</h3><p className="mt-1 text-xs text-slate-500">Active assignments across all routes sharing each vehicle.</p></div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="p-3">Student</th><th className="p-3">Class</th><th className="p-3">Route</th><th className="p-3">Pickup</th><th className="p-3">Action</th></tr></thead>
              <tbody>
                {data.assignments.map(item => <tr key={item.assignment_id} className="border-t">
                  <td className="p-3">{item.student_name}<div className="text-xs text-slate-500">{item.admission_no}</div></td>
                  <td className="p-3">{item.class_name} {item.section}</td>
                  <td className="p-3">{item.route_name}</td>
                  <td className="p-3">{item.pickup_point}</td>
                  <td className="p-3"><button type="button" disabled={saving} onClick={() => cancelAssignment(item.assignment_id, item.student_name)} className="text-red-600 hover:underline disabled:opacity-50">Cancel</button></td>
                </tr>)}
                {!data.assignments.length && <tr><td colSpan={5} className="p-5 text-center text-slate-500">No student transport assignments yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      </>}
    </div>
  );
};
