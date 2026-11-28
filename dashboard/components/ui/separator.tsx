import { cn } from "@/lib/utils";

export function Separator({
  className,
  vertical = false,
}: {
  className?: string;
  vertical?: boolean;
}): React.ReactElement {
  return (
    <div
      role="separator"
      aria-orientation={vertical ? "vertical" : "horizontal"}
      className={cn(vertical ? "mx-1 h-4 w-px bg-line" : "my-2 h-px w-full bg-line", className)}
    />
  );
}
