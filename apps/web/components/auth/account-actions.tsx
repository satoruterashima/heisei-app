'use client';

import { useState } from 'react';

import { Button } from '@/components/ui/button';

export function AccountActions() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function logout(url: string) {
    setBusy(true);
    setFailed(false);
    try {
      const response = await fetch(url, { method: 'POST', cache: 'no-store' });
      if (response.ok) return window.location.assign('/login');
      if (response.status === 401) return window.location.assign('/login?reason=expired');
      setFailed(true);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  }

  return (
    <div className="flex flex-col gap-2">
      <Button variant="secondary" disabled={busy} onClick={() => logout('/api/auth/logout')}>ログアウト</Button>
      <Button variant="outline" disabled={busy} onClick={() => logout('/api/auth/logout-all')}>すべての端末からログアウト</Button>
      {failed && <p role="alert" className="text-sm text-[#E63946]">ログアウトできませんでした。もう一度お試しください。</p>}
    </div>
  );
}
