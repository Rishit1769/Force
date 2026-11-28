import { cn } from "@/lib/utils";

/** A plain overflow container: no virtualisation, no observers, no scripts. */
export function ScrollArea({
  className,
  maxHeight = "24rem",
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { maxHeight?: string }): React.ReactElement {
  return (
    <div
      tabIndex={0}
      style={{ maxHeight }}
      className={cn("overflow-auto rounded border border-line bg-ink/60", className)}
      {...props}
    />
  );
}
