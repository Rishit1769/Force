import Link from "next/link";
import { projectCommandHref } from "@/lib/routes";

export function ProjectLink({ id, children }: {
  id: string | null | undefined;
  children: React.ReactNode;
}): React.ReactElement {
  return id ? <Link href={projectCommandHref(id)} className="text-accent">{children}</Link> : <>{children}</>;
}
