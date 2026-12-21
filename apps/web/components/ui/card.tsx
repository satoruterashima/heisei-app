import * as React from 'react';

import { cn } from '@/lib/utils';

// Visual spec: .claude/rules/design.md section 3 -- 12px radius, white surface,
// 1px #E5E7EB border, matching packages/ui's React Native <Card> for the same brand.
//
// React 19: `ref` is an ordinary prop on function components, so React.forwardRef is
// no longer needed (it is being phased out).

function Card({ className, ref, ...props }: React.HTMLAttributes<HTMLDivElement> & { ref?: React.Ref<HTMLDivElement> }) {
  return <div ref={ref} className={cn('rounded-card border border-[#E5E7EB] bg-heisei-surface p-4', className)} {...props} />;
}

function CardHeader({ className, ref, ...props }: React.HTMLAttributes<HTMLDivElement> & { ref?: React.Ref<HTMLDivElement> }) {
  return <div ref={ref} className={cn('mb-2 flex flex-col gap-1', className)} {...props} />;
}

function CardTitle({
  className,
  ref,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement> & { ref?: React.Ref<HTMLParagraphElement> }) {
  return <h3 ref={ref} className={cn('text-base font-bold text-heisei-secondary', className)} {...props} />;
}

function CardDescription({
  className,
  ref,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement> & { ref?: React.Ref<HTMLParagraphElement> }) {
  return <p ref={ref} className={cn('text-sm text-gray-500', className)} {...props} />;
}

function CardContent({ className, ref, ...props }: React.HTMLAttributes<HTMLDivElement> & { ref?: React.Ref<HTMLDivElement> }) {
  return <div ref={ref} className={cn('text-sm text-gray-700', className)} {...props} />;
}

function CardFooter({ className, ref, ...props }: React.HTMLAttributes<HTMLDivElement> & { ref?: React.Ref<HTMLDivElement> }) {
  return <div ref={ref} className={cn('mt-3 flex items-center gap-2', className)} {...props} />;
}

export { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter };
