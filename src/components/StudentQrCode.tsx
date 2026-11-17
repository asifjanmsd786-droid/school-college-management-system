import React, { useEffect, useRef, useState } from 'react';

declare global {
  interface Window {
    QRCode?: new (element: HTMLElement, options: {
      text: string;
      width: number;
      height: number;
      colorDark: string;
      colorLight: string;
      correctLevel?: number;
    }) => unknown;
  }
}

const QR_SCRIPT_ID = 'shawan-local-qr-generator';
const QR_SCRIPT_URL = 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js';

interface StudentQrCodeProps {
  admissionNo: string;
  size?: number;
}

export const StudentQrCode: React.FC<StudentQrCodeProps> = ({ admissionNo, size = 112 }) => {
  const targetRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    let cancelled = false;
    const renderCode = () => {
      if (cancelled || !targetRef.current || !window.QRCode) return;
      targetRef.current.replaceChildren();
      try {
        new window.QRCode(targetRef.current, {
          text: `SHW-STUDENT:${admissionNo}`,
          width: size,
          height: size,
          colorDark: '#052e24',
          colorLight: '#ffffff',
          correctLevel: 2,
        });
        setStatus('ready');
      } catch {
        setStatus('error');
      }
    };

    if (window.QRCode) {
      renderCode();
      return () => { cancelled = true; };
    }

    let script = document.getElementById(QR_SCRIPT_ID) as HTMLScriptElement | null;
    if (!script) {
      script = document.createElement('script');
      script.id = QR_SCRIPT_ID;
      script.src = QR_SCRIPT_URL;
      script.async = true;
      document.head.appendChild(script);
    }

    const handleLoad = () => renderCode();
    const handleError = () => { if (!cancelled) setStatus('error'); };
    script.addEventListener('load', handleLoad);
    script.addEventListener('error', handleError);
    if (window.QRCode) renderCode();

    return () => {
      cancelled = true;
      script?.removeEventListener('load', handleLoad);
      script?.removeEventListener('error', handleError);
    };
  }, [admissionNo, size]);

  return (
    <div className="flex flex-col items-center gap-1.5 rounded-lg bg-white p-2 text-center">
      <div ref={targetRef} className="flex items-center justify-center [&_img]:max-w-full [&_canvas]:max-w-full" style={{ minHeight: size, minWidth: size }} aria-label={`QR code for admission number ${admissionNo}`} />
      {status === 'loading' && <span className="text-[8px] text-neutral-500">Preparing QR…</span>}
      {status === 'error' && (
        <span className="max-w-[112px] text-[8px] font-semibold text-rose-700">
          QR library unavailable. Check internet and reopen this card.
        </span>
      )}
      {status === 'ready' && <span className="text-[8px] font-mono font-bold tracking-wide text-neutral-800">{admissionNo}</span>}
    </div>
  );
};
