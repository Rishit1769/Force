import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-full border px-2 py-[3px] text-2xs font-medium leading-none whitespace-nowrap",
  {
    variants: {
      tone: {
        neutral: "border-line-2 bg-panel-2 text-muted",
        accent: "border-accent/40 bg-accent/12 text-accent",
        ok: "border-ok/40 bg-ok/12 text-ok",
        bad: "border-bad/40 bg-bad/12 text-bad",
        warn: "border-warn/40 bg-warn/12 text-warn",
        idle: "border-idle/40 bg-idle/12 text-muted",
      },
    },
    defaultVariants: { tone: "neutral" },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...props }: BadgeProps): React.ReactElement {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}

export { badgeVariants };
