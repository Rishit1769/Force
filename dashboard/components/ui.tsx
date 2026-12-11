"use client";
import { useState } from "react";
import { duration, STATUS_LABEL, type Status } from "@/lib/model";

export function PaneHead({ title, meta, children }: { title: string; meta?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <header className="pane-head">
      <h2>{title}</h2>
      {meta !== undefined && <span className="meta">{meta}</span>}
      <span className="grow" />
      {children}
    </header>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="empty">{children}</p>;
}

export function Dot({ status }: { status: Status }) {
  return <span className="dot" data-status={status} title={STATUS_LABEL[status]} aria-label={STATUS_LABEL[status]} role="img" />;
}

export function State({ status }: { status: Status }) {
  return <span className="state" data-status={status}>{STATUS_LABEL[status]}</span>;
}

export function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="row"><dt>{label}</dt><dd>{children === null || children === undefined || children === "" ? <span className="dim">not recorded</span> : children}</dd></div>;
}

export function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="group"><h3>{title}</h3>{children}</section>;
}

export function Copy({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="button" onClick={() => {
      void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); });
    }}>{done ? "Copied" : label}</button>
  );
}

export const time = (value: string | number | null): string => {
  if (value === null) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleTimeString([], { hour12: false });
};

export const stamp = (value: string | null): string => {
  if (value === null) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString("en-CA") + " " + date.toLocaleTimeString([], { hour12: false });
};

export const elapsed = (started: string | null, ms: number | null, running: boolean, now: number): string =>
  duration(running && started ? Math.max(0, now - Date.parse(started)) : ms);
