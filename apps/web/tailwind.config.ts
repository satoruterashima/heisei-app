import type { Config } from 'tailwindcss';

// Color values are duplicated from packages/theme/src/index.ts (HEISEI_COLORS) as static
// hex strings because Tailwind's config file is evaluated at build time outside the React
// tree, where CSS custom properties aren't resolvable. Keep this object in sync with
// packages/theme manually -- there is no automated check for drift yet (see
// docs/dev/2026-11-09-claude-implementation-status.md for other known doc/code gaps).
const HEISEI_COLORS = {
  primary: '#0C4B63', // Deep Teal
  secondary: '#1A2E4A', // Navy
  accent: '#FF2D6F', // Neon Pink
  surfaceWarm: '#FFF6E6', // Soft Cream
  bg: '#F2F4F7', // Light Gray
  surface: '#FFFFFF', // White
  success: '#00A86B', // Pixel Green
  error: '#E63946', // Warning Red
} as const;

const config: Config = {
  darkMode: ['class'],
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        'heisei-primary': HEISEI_COLORS.primary,
        'heisei-secondary': HEISEI_COLORS.secondary,
        'heisei-accent': HEISEI_COLORS.accent,
        'heisei-surface-warm': HEISEI_COLORS.surfaceWarm,
        'heisei-bg': HEISEI_COLORS.bg,
        'heisei-surface': HEISEI_COLORS.surface,
        'heisei-success': HEISEI_COLORS.success,
        'heisei-error': HEISEI_COLORS.error,
        border: 'hsl(var(--border))',
        background: 'hsl(var(--background))',
        foreground: 'hsl(var(--foreground))',
      },
      borderRadius: {
        card: '12px',
      },
      fontFamily: {
        sans: ['"Noto Sans JP"', 'system-ui', 'sans-serif'],
      },
    },
  },
  plugins: [],
};

export default config;
