import React, { useEffect, useState } from 'react';
import type { ImgHTMLAttributes } from 'react';
import { getStoredToken, resolveBackendUrl } from '../../services/api';

type AuthenticatedImageProps = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> & {
  src: string;
};

/**
 * Private uploaded documents require authentication. A normal <img> request
 * cannot attach the tab-scoped Bearer fallback used when browsers block
 * cross-site cookies, so fetch the protected asset with the same auth policy
 * as the API and render it from a short-lived object URL.
 */
export const AuthenticatedImage: React.FC<AuthenticatedImageProps> = ({ src, ...imageProps }) => {
  const [resolvedSrc, setResolvedSrc] = useState('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl = '';

    setResolvedSrc('');
    setFailed(false);

    if (!src) {
      setFailed(true);
      return () => { active = false; };
    }

    // Only private document routes need an authenticated fetch. Public uploads,
    // data URLs, and external profile URLs retain normal browser image behavior.
    if (!src.includes('/api/documents/')) {
      setResolvedSrc(src);
      return () => { active = false; };
    }

    const load = async () => {
      try {
        const token = getStoredToken();
        const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};
        const response = await fetch(resolveBackendUrl(src), {
          method: 'GET',
          credentials: 'include',
          cache: 'no-store',
          headers,
        });
        if (!response.ok) {
          throw new Error(`Image request failed with status ${response.status}`);
        }
        const blob = await response.blob();
        if (!blob.type.startsWith('image/')) {
          throw new Error('The uploaded document is not an image.');
        }
        objectUrl = URL.createObjectURL(blob);
        if (active) setResolvedSrc(objectUrl);
      } catch {
        if (active) setFailed(true);
      }
    };

    void load();
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [src]);

  if (failed || !resolvedSrc) {
    return <span className="sr-only" role="img" aria-label={imageProps.alt || 'Image unavailable'} />;
  }

  return <img {...imageProps} src={resolvedSrc} />;
};
