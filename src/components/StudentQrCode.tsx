import React, { useEffect, useRef, useState } from 'react';
import { api } from '../services/api';

declare global {
  interface Window {
    QRCode?: new (element: HTMLElement, options: {
      text: string; width: number; height: number; colorDark: string; colorLight: string; correctLevel?: number;
    }) => unknown;
  }
}

const QR_SCRIPT_ID = 'shawan-local-qr-generator';
const QR_SCRIPT_URL = 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js';

interface StudentQrCodeProps { admissionNo: string; studentId?: string; userId?: string; size?: number; }

function ensureQrLibrary(): Promise<void> {
  if (window.QRCode) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let script = document.getElementById(QR_SCRIPT_ID) as HTMLScriptElement | null;
    if (!script) {
      script = document.createElement('script');
      script.id = QR_SCRIPT_ID;
      script.src = QR_SCRIPT_URL;
      script.async = true;
      document.head.appendChild(script);
    }
    const cleanup = () => {
      script?.removeEventListener('load', onLoad);
      script?.removeEventListener('error', onError);
    };
    const onLoad = () => { cleanup(); window.QRCode ? resolve() : reject(new Error('QR library did not initialize.')); };
    const onError = () => { cleanup(); reject(new Error('QR library unavailable.')); };
    script.addEventListener('load', onLoad, { once: true });
    script.addEventListener('error', onError, { once: true });
    if (window.QRCode) { cleanup(); resolve(); }
  });
}

export const StudentQrCode: React.FC<StudentQrCodeProps> = ({ admissionNo, studentId, userId, size = 112 }) => {
  const targetRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [message, setMessage] = useState('');

  useEffect(() => {
    let cancelled = false;
    let refreshTimer: number | null = null;
    const renderCode = async (value: string) => {
      await ensureQrLibrary();
      if (cancelled || !targetRef.current || !window.QRCode) return;
      targetRef.current.replaceChildren();
      new window.QRCode(targetRef.current, {
        text: value, width: size, height: size, colorDark: '#052e24', colorLight: '#ffffff', correctLevel: 2,
      });
      setStatus('ready');
    };
    const loadLiveToken = async () => {
      try {
        if (!studentId) throw new Error('Student portal authentication is required for a live attendance QR.');
        const result = await api.getStudentAttendanceQrToken(studentId);
        await renderCode(result.qr_value);
        if(cancelled)return;
        setMessage('Live attendance QR · refreshes automatically');
        if (!cancelled) refreshTimer = window.setTimeout(() => { void loadLiveToken(); }, 60_000);
      } catch (error: any) {
        if (!cancelled) { setStatus('error'); setMessage(error?.message || 'Unable to generate a secure live QR.'); }
      }
    };
    if (studentId) {
      void loadLiveToken();
    } else {
      void renderCode(`SHW-STUDENT:${admissionNo}`)
        .then(() => { if(!cancelled)setMessage('Printed ID QR · identity only'); })
        .catch((error: any) => { if (!cancelled) { setStatus('error'); setMessage(error?.message || 'QR library unavailable.'); } });
    }
    return () => {
      cancelled = true;
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
    };
  }, [admissionNo, studentId, userId, size]);

  return (
    <div className="flex flex-col items-center gap-1.5 rounded-lg bg-white p-2 text-center">
      <div ref={targetRef} className="flex items-center justify-center [&_img]:max-w-full [&_canvas]:max-w-full" style={{ minHeight: size, minWidth: size }} aria-label={studentId ? 'Short-lived live attendance QR code' : `Identity QR code for admission number ${admissionNo}`} />
      {status === 'loading' && <span className="text-[8px] text-neutral-500">Preparing secure QR…</span>}
      {status === 'error' && <span className="max-w-[140px] text-[8px] font-semibold text-rose-700">{message}</span>}
      {status === 'ready' && <span className="max-w-[140px] text-[8px] font-mono font-bold tracking-wide text-neutral-800">{studentId ? message : `ID ONLY · ${admissionNo}`}</span>}
    </div>
  );
};
