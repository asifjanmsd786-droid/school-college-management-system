import React, { useEffect, useRef, useState } from 'react';
import { Camera, CameraOff, CheckCircle2, RefreshCw } from 'lucide-react';
import type { AttendanceRecord } from '../types';

type BarcodeResult = { rawValue: string };
type BarcodeDetectorLike = { detect: (source: HTMLVideoElement) => Promise<BarcodeResult[]> };
type BarcodeDetectorConstructor = new (options: { formats: string[] }) => BarcodeDetectorLike;

interface TeacherQrAttendanceScannerProps {
  onCheckIn: (value: string) => Promise<AttendanceRecord>;
}

export const TeacherQrAttendanceScanner: React.FC<TeacherQrAttendanceScannerProps> = ({ onCheckIn }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const frameRef = useRef<number | null>(null);
  const detectorRef = useRef<BarcodeDetectorLike | null>(null);
  const busyRef = useRef(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [manualValue, setManualValue] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState('');
  const [scannedRecord, setScannedRecord] = useState<AttendanceRecord | null>(null);

  const stopCamera = () => {
    if (frameRef.current !== null) {
      window.cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
    detectorRef.current = null;
    setCameraActive(false);
  };

  const submitValue = async (value: string) => {
    const cleanValue = value.trim();
    if (!cleanValue || submitting || busyRef.current) return;
    if (!cleanValue.startsWith('SHW-ATTENDANCE:') && !cleanValue.startsWith('SHW-IDCARD:')) {
      setScannedRecord(null);
      setMessage('This is not a valid Shawan attendance QR. Check the student ID card or student portal QR.');
      return;
    }
    busyRef.current = true;
    setSubmitting(true);
    setMessage('');
    setScannedRecord(null);
    try {
      const record = await onCheckIn(cleanValue);
      setScannedRecord(record);
      setMessage(`Attendance marked successfully for ${record.student_name || record.student_id}.`);
      setManualValue('');
      stopCamera();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'QR check-in could not be completed.');
    } finally {
      busyRef.current = false;
      setSubmitting(false);
    }
  };

  const startCamera = async () => {
    setCameraError('');
    setMessage('');
    setScannedRecord(null);
    const Detector = (window as Window & { BarcodeDetector?: BarcodeDetectorConstructor }).BarcodeDetector;
    if (!Detector) {
      setCameraError('QR camera scanning is not supported by this browser. Use a connected QR scanner or enter the scanned code below.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      streamRef.current = stream;
      const detector = new Detector({ formats: ['qr_code'] });
      detectorRef.current = detector;
      setCameraActive(true);
      const video = videoRef.current;
      if (!video) {
        stopCamera();
        return;
      }
      video.srcObject = stream;
      await video.play();

      const scanFrame = async () => {
        if (!videoRef.current || !detectorRef.current || busyRef.current) return;
        try {
          const detected = await detectorRef.current.detect(videoRef.current);
          const match = detected.find(item => item.rawValue.startsWith('SHW-ATTENDANCE:') || item.rawValue.startsWith('SHW-IDCARD:'));
          if (match) {
            await submitValue(match.rawValue);
            return;
          }
        } catch {
          setCameraError('Unable to read the QR from the camera. Try better lighting or use the scanner input.');
        }
        frameRef.current = window.requestAnimationFrame(() => { void scanFrame(); });
      };
      frameRef.current = window.requestAnimationFrame(() => { void scanFrame(); });
    } catch {
      stopCamera();
      setCameraError('Camera permission was not granted or the camera is unavailable. You can still use the scanner input.');
    }
  };

  useEffect(() => () => stopCamera(), []);

  return (
    <section className="rounded-2xl border border-neutral-200 bg-white p-5 space-y-4">
      <div>
        <h3 className="text-sm font-bold text-neutral-900">Live QR attendance check-in</h3>
        <p className="mt-1 text-xs text-neutral-500">Scan a student’s short-lived QR. The server verifies your class assignment and records attendance only once for today.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {!cameraActive ? (
          <button type="button" onClick={() => void startCamera()} className="inline-flex items-center gap-2 rounded-xl bg-emerald-950 px-4 py-2.5 text-xs font-bold text-white">
            <Camera className="h-4 w-4" /> Start camera scanner
          </button>
        ) : (
          <button type="button" onClick={stopCamera} className="inline-flex items-center gap-2 rounded-xl border border-neutral-300 px-4 py-2.5 text-xs font-bold text-neutral-700">
            <CameraOff className="h-4 w-4" /> Stop camera
          </button>
        )}
      </div>
      <video ref={videoRef} muted playsInline className={cameraActive ? 'w-full max-w-md rounded-xl border border-neutral-200 bg-neutral-950' : 'hidden'} />
      {cameraError && <p role="alert" className="text-xs text-amber-800">{cameraError}</p>}
      <form onSubmit={event => { event.preventDefault(); void submitValue(manualValue); }} className="flex flex-col gap-2 sm:flex-row">
        <input
          aria-label="Scanned attendance QR value"
          autoComplete="off"
          value={manualValue}
          onChange={event => setManualValue(event.target.value)}
          placeholder="Use a QR scanner or paste the scanned code"
          className="min-w-0 flex-1 rounded-xl border border-neutral-300 px-3 py-2.5 text-xs"
        />
        <button type="submit" disabled={submitting || !manualValue.trim()} className="inline-flex items-center justify-center gap-2 rounded-xl bg-neutral-900 px-4 py-2.5 text-xs font-bold text-white disabled:opacity-50">
          {submitting ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
          {submitting ? 'Checking…' : 'Check in'}
        </button>
      </form>
      {message && <p role="status" className="text-xs font-semibold text-neutral-700">{message}</p>}
      {scannedRecord && (
        <div role="status" aria-live="polite" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 space-y-2">
          <div className="flex items-center gap-2 text-sm font-bold text-emerald-900">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            Attendance confirmed
          </div>
          <p className="text-base font-bold text-neutral-950">{scannedRecord.student_name || scannedRecord.student_id}</p>
          <div className="grid grid-cols-2 gap-2 text-xs text-neutral-700">
            <p>Class: <strong>{scannedRecord.class_name}</strong></p>
            <p>Section: <strong>{scannedRecord.section}</strong></p>
            <p>Date: <strong>{scannedRecord.date}</strong></p>
            <p>Status: <strong>{scannedRecord.status}</strong></p>
          </div>
        </div>
      )}
    </section>
  );
};
