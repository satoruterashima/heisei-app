import { MAX_POST_LENGTH } from '@heisei/validation';

import { cn } from '@/lib/utils';

export interface CharacterCounterProps {
  count: number;
  max?: number;
}

// Mirrors packages/ui/src/CharacterCounter.tsx (React Native) thresholds exactly, per
// the instruction to reuse the existing 141-char judgement rule rather than invent a new
// one. Kept as a separate web-native component (no React Native View/StyleSheet) rather
// than a shared cross-platform import, since the two render targets are incompatible;
// see docs/dev/2026-11-09-claude-implementation-status.md for other known duplication.
export function CharacterCounter({ count, max = MAX_POST_LENGTH }: CharacterCounterProps) {
  const isOver = count > max;
  const colorClass =
    count > max
      ? 'text-heisei-error font-bold'
      : count >= 131
        ? 'text-heisei-accent'
        : count >= 100
          ? 'text-[#D97706]'
          : 'text-heisei-secondary';

  return (
    <span className={cn('text-xs font-semibold tabular-nums', colorClass)} aria-live="polite">
      {count} / {max}
      {isOver ? '（文字数超過）' : ''}
    </span>
  );
}
