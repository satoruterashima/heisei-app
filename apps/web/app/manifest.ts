import type { MetadataRoute } from 'next';

// Icons are cropped from the official logo (モックアップ/ロゴ正式.png) -- see
// apps/web/public/icons/README.md for how, and docs/dev/2026-11-09-claude-implementation-status.md
// for why this should be replaced by a proper exported icon asset before real publication
// (same caveat already raised for apps/mobile's missing assets, Issue #3).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'HEISEI',
    short_name: 'HEISEI',
    description: '話題と趣味でつながる交流SNS「HEISEI」',
    start_url: '/',
    display: 'standalone',
    background_color: '#F2F4F7', // HEISEI_COLORS.bg
    theme_color: '#0C4B63', // HEISEI_COLORS.primary
    lang: 'ja',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    ],
  };
}
