import { Alert } from './icons';

export function ErrorNote({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return <div role="alert" className="flex items-start gap-2.5 rounded-xl bg-beet-soft px-3.5 py-3 text-sm text-beet-dark"><Alert className="mt-0.5 size-4 shrink-0" /><div className="flex-1">{children}</div>{action}</div>;
}
export function WarnNote({ children }: { children: React.ReactNode }) {
  return <p className="rounded-xl bg-warn-soft px-3 py-2 text-sm text-warn">{children}</p>;
}
