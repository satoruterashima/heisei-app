'use client';

import { useEffect } from 'react';

// See public/sw.js for why this intentionally registers a no-op worker.
export function PwaRegister() {
  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Installability is a progressive enhancement; a failed registration (e.g. in
      // a dev environment served over plain HTTP) must never break the page.
    });
  }, []);

  return null;
}
