'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { cn } from '@/lib/utils';
import { NAV_ITEMS } from '@/components/layout/nav-items';

// Visible on phone/tablet widths only (md:hidden); desktop uses Header's horizontal nav
// instead, per "スマートフォン、タブレット、PCに対応する" (HEISEI-WEB-001 section 5).
// Fixed 5-item order mirrors apps/mobile's bottom nav exactly.
export function BottomNav() {
  const pathname = usePathname();

  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-40 border-t border-[#E5E7EB] bg-white/95 backdrop-blur [padding-bottom:env(safe-area-inset-bottom)] md:hidden"
      aria-label="メインナビゲーション"
    >
      <div className="mx-auto flex max-w-5xl items-stretch justify-between px-2 py-1.5">
        {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
          const active = href === '/' ? pathname === '/' : pathname.startsWith(href);
          return (
            <Link
              key={href}
              href={href}
              className="flex flex-1 flex-col items-center gap-0.5 rounded-lg py-1.5 text-[10px]"
            >
              <Icon size={22} className={active ? 'text-heisei-accent' : 'text-heisei-secondary'} />
              <span className={cn('font-medium', active ? 'text-heisei-accent' : 'text-heisei-secondary')}>
                {label}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
