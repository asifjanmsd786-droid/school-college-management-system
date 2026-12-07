import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {useAuth} from '../context/AuthContext';
import {api} from '../services/api';
import {Student,TransportOverview} from '../types';
type VehicleForm={registration_no:string;vehicle_type:string;capacity:string;driver_name:string;driver_phone:string};
type RouteForm={name:string;area:string;vehicle_id:string;monthly_fee:string;pickup_points:string};
export const AdminTransportManagement:React.FC=()=>{
 const {user}=useAuth();
 const [data,setData]=useState<TransportOverview>({vehicles:[],routes:[],assignments:[]});
 const [students,setStudents]=useState<Student[]>([]);
 const [vehicle,setVehicle]=useState<VehicleForm>({registration_no:'',vehicle_type:'Coaster',capacity:'20',driver_name:'',driver_phone:''});
 const [route,setRoute]=useState<RouteForm>({name:'',area:'',vehicle_id:'',monthly_fee:'0',pickup_points:''});
 const [assignment,setAssignment]=useState({student_id:'',route_id:'',pickup_point:''});
 const [loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 const loadVersion=useRef(0);
 const refresh=useCallback(async()=>{const version=++loadVersion.current;setLoading(true);setError('');try{const [overview,studentRows]=await Promise.all([api.getTransportOverview(),api.getStudents()]);if(version===loadVersion.current){setData(overview);setStudents(studentRows.filter(s=>s.academic_status==='Active'));}}catch(e:any){if(version===loadVersion.current)setError(e?.message||'Unable to load transport records.');}finally{if(version===loadVersion.current)setLoading(false);}},[user?.id]);
 useEffect(()=>{setData({vehicles:[],routes:[],assignments:[]});setStudents([]);void refresh();return()=>{loadVersion.current+=1;};},[refresh]);
 const selectedRoute=data.routes.find(r=>r.route_id===assignment.route_id);
 const counts=useMemo(()=>({vehicles:data.vehicles.length,routes:data.routes.length,students:data.assignments.length}),[data]);
 const submit=async(fn:()=>Promise<unknown>,reset:()=>void)=>{setSaving(true);setError('');setMessage('');try{await fn();reset();setMessage('Saved successfully.');await refresh();}catch(e:any){setError(e?.message||'Operation failed.');}finally{setSaving(false);}};
 const editVehicle=async(v:TransportOverview['vehicles'][number])=>{
  const registration=window.prompt('Vehicle registration number',v.registration_no);if(registration===null)return;
  const type=window.prompt('Vehicle type',v.vehicle_type);if(type===null)return;
  const capacity=window.prompt('Seat capacity',String(v.capacity));if(capacity===null)return;
  const driver=window.prompt('Driver name',v.driver_name);if(driver===null)return;
  const phone=window.prompt('Driver phone',v.driver_phone||'');if(phone===null)return;
  const active=window.confirm('Keep this vehicle active? Choose Cancel to deactivate it.');
  await submit(()=>api.updateTransportVehicle(v.vehicle_id,{registration_no:registration,vehicle_type:type,capacity:Number(capacity),driver_name:driver,driver_phone:phone,active}),()=>{});
 };
 const editRoute=async(r:TransportOverview['routes'][number])=>{
  const name=window.prompt('Route name',r.name);if(name===null)return;
  const area=window.prompt('Area / locality',r.area);if(area===null)return;
  const fee=window.prompt('Monthly fee (PKR)',String(r.monthly_fee));if(fee===null)return;
  const points=window.prompt('Pickup points (comma separated)',r.pickup_points.join(', '));if(points===null)return;
  const active=window.confirm('Keep this route active? Choose Cancel to deactivate it.');
  await submit(()=>api.updateTransportRoute(r.route_id,{name,area,vehicle_id:r.vehicle_id,monthly_fee:Number(fee),pickup_points:points.split(',').map(x=>x.trim()).filter(Boolean),active}),()=>{});
 };
 return <div className="space-y-6">
  <div><h2 className="text-2xl font-bold text-slate-900">Transport Management</h2><p className="text-sm text-slate-500 mt-1">Manage vehicles, routes, pickup points and student assignments.</p></div>
  {error&&<div role="alert" className="rounded-xl bg-red-50 text-red-700 p-3 text-sm">{error}</div>}{message&&<div role="status" className="rounded-xl bg-emerald-50 text-emerald-700 p-3 text-sm">{message}</div>}
  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">{[['Active vehicles',counts.vehicles],['Active routes',counts.routes],['Assigned students',counts.students]].map(([label,value])=><div key={label} className="rounded-xl border bg-white p-4"><div className="text-sm text-slate-500">{label}</div><div className="text-2xl font-bold">{value}</div></div>)}</div>
  {loading?<div className="p-8 text-center text-slate-500">Loading transport records…</div>:<>
  <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
   <form className="rounded-xl border bg-white p-5 space-y-3" onSubmit={e=>{e.preventDefault();void submit(()=>api.createTransportVehicle({...vehicle,capacity:Number(vehicle.capacity)}),()=>setVehicle({registration_no:'',vehicle_type:'Coaster',capacity:'20',driver_name:'',driver_phone:''}));}}>
    <h3 className="font-semibold text-lg">Add vehicle</h3>
    <div className="grid grid-cols-2 gap-2">{([['registration_no','Registration no.'],['vehicle_type','Vehicle type'],['capacity','Seat capacity'],['driver_name','Driver name'],['driver_phone','Driver phone']] as const).map(([key,label])=><label key={key} className="text-xs text-slate-600">{label}<input required={key!=='driver_phone'} type={key==='capacity'?'number':'text'} min={key==='capacity'?1:undefined} value={vehicle[key]} onChange={e=>setVehicle(v=>({...v,[key]:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label>)}</div>
    <button disabled={saving} className="rounded-lg bg-slate-900 text-white px-4 py-2 text-sm disabled:opacity-50">Save vehicle</button>
   </form>
   <form className="rounded-xl border bg-white p-5 space-y-3" onSubmit={e=>{e.preventDefault();void submit(()=>api.createTransportRoute({...route,pickup_points:route.pickup_points.split(',').map(x=>x.trim()).filter(Boolean),monthly_fee:Number(route.monthly_fee)}),()=>setRoute({name:'',area:'',vehicle_id:'',monthly_fee:'0',pickup_points:''}));}}>
    <h3 className="font-semibold text-lg">Create route</h3>
    <div className="grid grid-cols-2 gap-2">{([['name','Route name'],['area','Area / locality'],['monthly_fee','Monthly fee (PKR)'],['pickup_points','Pickup points (comma separated)']] as const).map(([key,label])=><label key={key} className="text-xs text-slate-600">{label}<input required value={route[key]} onChange={e=>setRoute(v=>({...v,[key]:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm"/></label>)}</div>
    <label className="block text-xs text-slate-600">Vehicle<select required value={route.vehicle_id} onChange={e=>setRoute(v=>({...v,vehicle_id:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm"><option value="">Select vehicle</option>{data.vehicles.map(v=><option key={v.vehicle_id} value={v.vehicle_id}>{v.registration_no} · {v.capacity} seats</option>)}</select></label>
    <button disabled={saving||!data.vehicles.length} className="rounded-lg bg-slate-900 text-white px-4 py-2 text-sm disabled:opacity-50">Save route</button>
   </form>
  </div>
  <form className="rounded-xl border bg-white p-5 space-y-3" onSubmit={e=>{e.preventDefault();void submit(()=>api.assignTransportStudent(assignment),()=>setAssignment({student_id:'',route_id:'',pickup_point:''}));}}>
   <h3 className="font-semibold text-lg">Assign student to route</h3><div className="grid grid-cols-1 md:grid-cols-3 gap-3">
    <label className="text-xs text-slate-600">Active student<select required value={assignment.student_id} onChange={e=>setAssignment(v=>({...v,student_id:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm"><option value="">Select student</option>{students.map(s=><option key={s.id} value={s.id}>{s.full_name} · {s.admission_no}</option>)}</select></label>
    <label className="text-xs text-slate-600">Route<select required value={assignment.route_id} onChange={e=>setAssignment(v=>({...v,route_id:e.target.value,pickup_point:''}))} className="mt-1 w-full rounded-lg border p-2 text-sm"><option value="">Select route</option>{data.routes.map(r=><option key={r.route_id} value={r.route_id}>{r.name} · PKR {r.monthly_fee}/month</option>)}</select></label>
    <label className="text-xs text-slate-600">Pickup point<select required value={assignment.pickup_point} onChange={e=>setAssignment(v=>({...v,pickup_point:e.target.value}))} className="mt-1 w-full rounded-lg border p-2 text-sm"><option value="">Select pickup</option>{(selectedRoute?.pickup_points||[]).map(p=><option key={p}>{p}</option>)}</select></label>
   </div><button disabled={saving||!data.routes.length||!students.length} className="rounded-lg bg-blue-700 text-white px-4 py-2 text-sm disabled:opacity-50">Assign transport</button>
  </form>
  <section className="rounded-xl border bg-white overflow-hidden"><div className="p-4 border-b font-semibold">Vehicles and routes</div><div className="overflow-x-auto"><table className="w-full text-sm"><thead className="bg-slate-50 text-left"><tr><th className="p-3">Route / vehicle</th><th className="p-3">Driver</th><th className="p-3">Pickup points</th><th className="p-3">Monthly fee</th><th className="p-3">Manage</th></tr></thead><tbody>{data.routes.map(r=>{const v=data.vehicles.find(x=>x.vehicle_id===r.vehicle_id);return <tr key={r.route_id} className="border-t"><td className="p-3"><div className="font-medium">{r.name}</div><div className="text-xs text-slate-500">{v?.registration_no||r.vehicle_label} · {v?.capacity||'—'} seats</div></td><td className="p-3">{v?.driver_name||'—'}<div className="text-xs text-slate-500">{v?.driver_phone}</div></td><td className="p-3">{r.pickup_points.join(', ')}</td><td className="p-3">PKR {r.monthly_fee.toLocaleString()}</td><td className="p-3"><div className="flex flex-wrap gap-2"><button type="button" disabled={saving||!v} onClick={()=>v&&void editVehicle(v)} className="rounded-lg border px-3 py-1.5 text-xs font-medium text-slate-700 disabled:opacity-40">Edit vehicle</button><button type="button" disabled={saving} onClick={()=>void editRoute(r)} className="rounded-lg border px-3 py-1.5 text-xs font-medium text-blue-700">Edit route</button></div></td></tr>})}{!data.routes.length&&<tr><td colSpan={5} className="p-5 text-center text-slate-500">No routes added yet.</td></tr>}</tbody></table></div></section>
  <section className="rounded-xl border bg-white overflow-hidden"><div className="p-4 border-b font-semibold">Student transport register</div><div className="overflow-x-auto"><table className="w-full text-sm"><thead className="bg-slate-50 text-left"><tr><th className="p-3">Student</th><th className="p-3">Class</th><th className="p-3">Route</th><th className="p-3">Pickup</th><th className="p-3">Action</th></tr></thead><tbody>{data.assignments.map(a=><tr key={a.assignment_id} className="border-t"><td className="p-3">{a.student_name}<div className="text-xs text-slate-500">{a.admission_no}</div></td><td className="p-3">{a.class_name} {a.section}</td><td className="p-3">{a.route_name}</td><td className="p-3">{a.pickup_point}</td><td className="p-3"><button disabled={saving} onClick={()=>{if(window.confirm('Cancel this student transport assignment?'))void submit(()=>api.cancelTransportAssignment(a.assignment_id),()=>{});}} className="text-red-600 hover:underline">Cancel</button></td></tr>)}{!data.assignments.length&&<tr><td colSpan={5} className="p-5 text-center text-slate-500">No student assignments yet.</td></tr>}</tbody></table></div></section>
  </>}
 </div>;
};
