"use client";

const EYE = (
  <svg viewBox="0 0 16 16" fill="none">
    <path d="M1.5 8C4 4.5 12 4.5 14.5 8C12 11.5 4 11.5 1.5 8Z" stroke="currentColor" strokeWidth="1.3" />
    <circle cx="8" cy="8" r="1.9" fill="currentColor" />
  </svg>
);
const PEN = (
  <svg viewBox="0 0 16 16" fill="none">
    <path d="M3 13L2.6 11.2L10.5 3.3L12.7 5.5L4.8 13.4L3 13Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
  </svg>
);
const DB = (
  <svg viewBox="0 0 16 16" fill="none">
    <ellipse cx="8" cy="3.4" rx="5" ry="2" stroke="currentColor" strokeWidth="1.3" />
    <path d="M3 3.4V12.6C3 13.7 5.2 14.6 8 14.6C10.8 14.6 13 13.7 13 12.6V3.4" stroke="currentColor" strokeWidth="1.3" />
    <path d="M11 7.5H13.5M12.25 6.25V8.75" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
  </svg>
);

/** Capability glyphs: eye=read, pencil=write, +db=schema author (DATA_DEFINE). */
export function CapBadge({ capability, canDefineData }: { capability: string; canDefineData: boolean }) {
  const read = capability === "READ" || capability === "READ_WRITE";
  const write = capability === "WRITE" || capability === "READ_WRITE";
  const cls = capability === "READ_WRITE" ? "both" : write ? "write" : "read";
  return (
    <span className={`cap ${cls}`} title={`${capability}${canDefineData ? " · schema author" : ""}`}>
      {read && EYE}
      {write && PEN}
      {canDefineData && <span className="cap data" style={{ color: "#bd7bff" }}>{DB}</span>}
    </span>
  );
}
