"use client";

import { cva, type VariantProps } from "class-variance-authority";
import { forwardRef } from "react";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 rounded border text-xs font-medium transition-colors whitespace-nowrap disabled:pointer-events-none disabled:opacity-45",
  {
    variants: {
      variant: {
        default: "border-accent/40 bg-accent/15 text-accent hover:bg-accent/25",
        solid: "border-accent bg-accent text-ink hover:bg-accent/85",
        outline: "border-line-2 bg-panel text-fg hover:border-line-2 hover:bg-panel-2",
        ghost: "border-transparent text-muted hover:bg-panel-2 hover:text-fg",
        danger: "border-bad/40 bg-bad/15 text-bad hover:bg-bad/25",
      },
      size: {
        sm: "h-6 px-2",
        md: "h-7 px-2.5",
        icon: "h-7 w-7",
      },
    },
    defaultVariants: { variant: "outline", size: "md" },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, type = "button", ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
});

export { buttonVariants };
