import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full text-sm font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-heisei-accent focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        // Neon Pink is the primary CTA color per .claude/rules/design.md section 5.
        primary: 'bg-heisei-accent text-white hover:opacity-90 active:opacity-80',
        secondary: 'bg-heisei-primary text-white hover:opacity-90 active:opacity-80',
        outline: 'border border-heisei-secondary/30 text-heisei-secondary bg-transparent hover:bg-heisei-secondary/5',
        ghost: 'text-heisei-secondary hover:bg-heisei-secondary/5',
      },
      size: {
        default: 'h-11 px-5 py-2',
        sm: 'h-9 px-4 text-xs',
        lg: 'h-12 px-6 text-base',
        icon: 'h-11 w-11',
      },
    },
    defaultVariants: {
      variant: 'primary',
      size: 'default',
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  ref?: React.Ref<HTMLButtonElement>;
}

// React 19: `ref` is an ordinary prop on function components, so React.forwardRef is
// no longer needed (it is being phased out).
function Button({ className, variant, size, ref, ...props }: ButtonProps) {
  return <button ref={ref} className={cn(buttonVariants({ variant, size, className }))} {...props} />;
}

export { Button, buttonVariants };
