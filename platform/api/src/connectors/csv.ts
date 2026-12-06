// Small CSV reader for uploads: quoted fields, commas inside numbers, $ and %, and accounting negatives "(1,234)".
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], f = '', q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows.map(r => r.map(x => x.trim())).filter(r => r.some(x => x !== ''));
}

/** "1,234" → 1234; "(1,234)" → -1234; "4.5%" → 0.045; "" → null; anything else → NaN. */
export function num(v: string | undefined): number | null {
  if (v == null) return null;
  let t = v.trim(); if (!t || t === '-' || /^n\/?a$/i.test(t)) return null;
  let neg = false; if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  const pct = t.endsWith('%'); t = t.replace(/[$,%\s]/g, '');
  if (t.startsWith('-')) { neg = !neg; t = t.slice(1); }
  const n = Number(t); if (!t || !isFinite(n)) return NaN;
  return (neg ? -n : n) / (pct ? 100 : 1);
}

export const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
