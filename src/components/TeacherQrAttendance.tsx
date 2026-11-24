import React,{useEffect,useRef,useState} from 'react';
import {useAuth} from '../context/AuthContext';
import {api} from '../services/api';

interface Props { className:string; section:string; date:string; onMarked:()=>void; }

export const TeacherQrAttendance:React.FC<Props>=({className,section,date,onMarked})=>{
 const {user}=useAuth();
 const [cameraActive,setCameraActive]=useState(false);
 const [cameraError,setCameraError]=useState('');
 const [manualCode,setManualCode]=useState('');
 const [busy,setBusy]=useState(false);
 const [notice,setNotice]=useState<{type:'success'|'error';text:string}|null>(null);
 const videoRef=useRef<HTMLVideoElement>(null);
 const streamRef=useRef<MediaStream|null>(null);
 const timerRef=useRef<number|null>(null);
 const busyRef=useRef(false);
 const scopeVersionRef=useRef(0);

 const stopCamera=()=>{
  if(timerRef.current!==null){window.clearInterval(timerRef.current);timerRef.current=null;}
  streamRef.current?.getTracks().forEach(track=>track.stop());streamRef.current=null;
  if(videoRef.current)videoRef.current.srcObject=null;
  setCameraActive(false);
 };
 useEffect(()=>{scopeVersionRef.current+=1;busyRef.current=false;stopCamera();setManualCode('');setNotice(null);setBusy(false);return()=>stopCamera();},[user?.id,className,section,date]);

 const checkIn=async(value:string)=>{
  if(busyRef.current)return;
  const scopeVersion=scopeVersionRef.current;
  busyRef.current=true;setBusy(true);setNotice(null);
  try{
   const result=await api.teacherQrAttendance({qr_value:value,date,class_name:className,section});
   if(scopeVersion===scopeVersionRef.current){setNotice({type:'success',text:result.message});setManualCode('');onMarked();}
  }catch(e:any){if(scopeVersion===scopeVersionRef.current)setNotice({type:'error',text:e?.message||'QR attendance check-in failed.'});}
  finally{busyRef.current=false;if(scopeVersion===scopeVersionRef.current)setBusy(false);}
 };

 const startCamera=async()=>{
  const scopeVersion=scopeVersionRef.current;
  setCameraError('');setNotice(null);
  if(!navigator.mediaDevices?.getUserMedia){setCameraError('Camera access is not available in this browser. Use manual admission code below.');return;}
  const Detector=(window as any).BarcodeDetector;
  if(!Detector){setCameraError('This browser does not support QR scanning. Try Chrome on Android or use manual admission code.');return;}
  try{
   const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
   if(scopeVersion!==scopeVersionRef.current){stream.getTracks().forEach(track=>track.stop());return;}
   streamRef.current=stream;
   if(videoRef.current){videoRef.current.srcObject=stream;await videoRef.current.play();}
   const detector=new Detector({formats:['qr_code']});
   setCameraActive(true);
   timerRef.current=window.setInterval(async()=>{
    const video=videoRef.current;
    if(!video||video.readyState<2||busyRef.current)return;
    try{const codes=await detector.detect(video);const value=String(codes?.[0]?.rawValue||'').trim();if(value){stopCamera();await checkIn(value);}}
    catch{/* Ignore individual frame decode errors. */}
   },450);
  }catch(e:any){stopCamera();if(scopeVersion===scopeVersionRef.current)setCameraError(e?.name==='NotAllowedError'?'Camera permission was denied. Allow camera access or use manual entry.':'Could not start the camera. Use manual admission code.');}
 };

 return <section className="rounded-2xl border border-indigo-200 bg-indigo-50/50 p-5 space-y-4">
  <div><h3 className="font-bold text-neutral-900">QR Smart Attendance</h3><p className="text-xs text-neutral-600 mt-1">Scan the student live QR from their portal. Live QR codes expire after 90 seconds and can only be used once.</p></div>
  <div className="flex flex-wrap gap-2">
   {!cameraActive?<button type="button" onClick={()=>void startCamera()} disabled={busy||!className} className="rounded-xl bg-indigo-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Start camera scanner</button>:<button type="button" onClick={stopCamera} className="rounded-xl bg-neutral-800 px-4 py-2 text-sm font-semibold text-white">Stop scanner</button>}
   <span className="self-center text-xs text-neutral-500">Class: {className||'Select a class'} · Section: {section||'A'} · {date}</span>
  </div>
  <video ref={videoRef} muted playsInline className={cameraActive?'w-full max-w-md rounded-xl bg-black aspect-video object-cover':'hidden'}/>
  {cameraError&&<p role="alert" className="text-sm text-amber-800">{cameraError}</p>}
  <form className="flex flex-col sm:flex-row gap-2" onSubmit={e=>{e.preventDefault();if(manualCode.trim())void checkIn(manualCode.trim());}}>
   <input value={manualCode} onChange={e=>setManualCode(e.target.value)} placeholder="Manual admission number (teacher-authorized fallback)" className="min-w-0 flex-1 rounded-xl border border-neutral-300 bg-white px-3 py-2 text-sm" aria-label="Student admission number"/>
   <button disabled={busy||!manualCode.trim()||!className} className="rounded-xl bg-neutral-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy?'Checking…':'Mark present'}</button>
  </form>
  {notice&&<p role={notice.type==='error'?'alert':'status'} className={`rounded-lg p-3 text-sm ${notice.type==='success'?'bg-emerald-100 text-emerald-800':'bg-rose-100 text-rose-800'}`}>{notice.text}</p>}
 </section>;
};
