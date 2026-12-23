import React, { useEffect, useState } from 'react';
import { getStoredToken, resolveBackendUrl } from '../../services/api';

type AuthenticatedDocumentProps = {
  src: string;
  title?: string;
  className?: string;
};

/**
 * Displays private uploaded payment proof using the same authenticated
 * request path as the API. Supports both image files and PDF documents.
 */
export const AuthenticatedDocument: React.FC<AuthenticatedDocumentProps> = ({
  src,
  title = 'Uploaded document',
  className = '',
}) => {
  const [objectUrl, setObjectUrl] = useState('');
  const [mimeType, setMimeType] = useState('');
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    let active = true;
    let createdUrl = '';
    setObjectUrl('');
    setMimeType('');
    setLoadError('');

    const load = async () => {
      try {
        const token = getStoredToken();
        const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};
        const isPrivateDocument = src.includes('/api/documents/');
        const response = isPrivateDocument
          ? await fetch(resolveBackendUrl(src), {
              method: 'GET',
              credentials: 'include',
              cache: 'no-store',
              headers,
            })
          : null;

        if (isPrivateDocument) {
          if (!response?.ok) throw new Error(`Document request failed (HTTP ${response?.status || 0}).`);
          const blob = await response.blob();
          const detectedType = (blob.type || response.headers.get('content-type') || '').toLowerCase();
          if (!detectedType.startsWith('image/') && detectedType !== 'application/pdf') {
            throw new Error('This proof is not a supported image or PDF document.');
          }
          createdUrl = URL.createObjectURL(blob);
          if (active) {
            setMimeType(detectedType);
            setObjectUrl(createdUrl);
          }
          return;
        }

        const normalized = src.toLowerCase().split('?')[0];
        const inferredType = normalized.endsWith('.pdf') ? 'application/pdf' : 'image/unknown';
        if (active) {
          setMimeType(inferredType);
          setObjectUrl(src);
        }
      } catch (error: unknown) {
        if (active) setLoadError(error instanceof Error ? error.message : 'Unable to load deposit slip proof.');
      }
    };

    if (src) void load();
    else setLoadError('No deposit slip document was attached.');
    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [src]);

  if (loadError) {
    return (
      <div className="w-full rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        <p>{loadError}</p>
        <a href={resolveBackendUrl(src)} target="_blank" rel="noreferrer" className="mt-2 inline-flex font-semibold underline">
          Open original document
        </a>
      </div>
    );
  }

  if (!objectUrl) {
    return <div className="p-8 text-sm text-neutral-500">Loading deposit slip proof…</div>;
  }

  if (mimeType === 'application/pdf') {
    return (
      <iframe
        src={objectUrl}
        title={title}
        className="h-[70vh] w-full rounded-lg border border-neutral-200 bg-white"
      />
    );
  }

  return (
    <img
      src={objectUrl}
      alt={title}
      className={className || 'max-h-[70vh] max-w-full rounded-lg object-contain'}
    />
  );
};
