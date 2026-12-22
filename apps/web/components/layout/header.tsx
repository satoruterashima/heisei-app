'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { cn } from '@/lib/utils';
import { NAV_ITEMS } from '@/components/layout/nav-items';

// Short lockup only (cassette icon + "HEISEI" wordmark, no tagline) per
// .claude/rules/design.md section 6: the full lockup with the "あの頃と、つながるSNS。"
// tagline is reserved for LP/store/promotional use, never the in-service header.
export function Header() {
  const pathname = usePathname();

  return (
    <header className="sticky top-0 z-40 border-b border-[#E5E7EB] bg-white/95 backdrop-blur supports-[backdrop-filter]:bg-white/80">
      <div className="mx-auto flex h-16 max-w-5xl items-center justify-between px-4">
        <Link href="/" className="flex items-center gap-2" aria-label="HEISEI ホーム">
          {/* A plain img: next/image writes an inline style attribute, which the CSP (style-src 'self') refuses. */}
          <img src="/icons/icon-192.png" alt="" width={32} height={32} className="rounded-md" />
          <span className="text-lg font-bold text-heisei-primary">HEISEI</span>
        </Link>

        <nav className="hidden items-center gap-1 md:flex" aria-label="メインナビゲーション">
          {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
            const active = href === '/' ? pathname === '/' : pathname.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                className={cn(
                  'flex items-center gap-1.5 rounded-full px-3 py-2 text-sm font-medium transition-colors',
                  active ? 'bg-heisei-accent/10 text-heisei-accent' : 'text-heisei-secondary hover:bg-heisei-secondary/5',
                )}
              >
                <Icon size={16} />
                {label}
              </Link>
            );
          })}
        </nav>

        <div className="flex items-center gap-2">
          <Link href="/account" className="flex h-11 w-11 items-center justify-center" aria-label="アカウント">
            <span className="h-9 w-9 rounded-full bg-heisei-primary/15" aria-hidden />
          </Link>
        </div>
      </div>
    </header>
  );
}
