import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';

import { Header } from '@/components/layout/header';
import { BottomNav } from '@/components/layout/bottom-nav';
import { PwaRegister } from '@/components/pwa-register';
import './globals.css';

export const metadata: Metadata = {
  title: {
    default: 'HEISEI',
    template: '%s | HEISEI',
  },
  description: '話題と趣味でつながる交流SNS「HEISEI」',
  manifest: '/manifest.webmanifest',
  icons: {
    icon: '/icons/favicon-32.png',
    apple: '/icons/icon-192.png',
  },
};

export const viewport: Viewport = {
  // Deep Teal, matching HEISEI_COLORS.primary (packages/theme) and the mobile header bar.
  themeColor: '#0C4B63',
  width: 'device-width',
  initialScale: 1,
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Reading the request headers makes every page dynamic, which the per-request CSP nonce needs.
  await headers();
  return (
    <html lang="ja">
      <body className="font-sans antialiased">
        <Header />
        <main className="mx-auto min-h-[calc(100dvh-4rem)] max-w-5xl px-4 pb-24 pt-4 md:pb-10">
          {children}
        </main>
        <BottomNav />
        <PwaRegister />
      </body>
    </html>
  );
}
