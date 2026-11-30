export function projectCommandHref(id: string): string {
  return `/projects/command?id=${encodeURIComponent(id)}`;
}
