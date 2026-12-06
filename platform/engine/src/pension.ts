// Pension and VEBA (retiree health trust) reviews, and the yearly employer cost that flows into the
// organization's forecast. The review math is lifted from the current tool (pension.lifted.ts).
import { create } from './pension.lifted.ts';
import type { Client } from './types.ts';
import type { AssetClass } from './portfolio.ts';

/** The firm's primary CMA set (classes + correlation), as the pension review uses it. */
export interface FirmCma { sl: AssetClass[]; C: number[][] | null; label?: string }

export function pensionEngine(cma: FirmCma | null) {
  const L = create({ IAM: { cmaFC: () => cma } });
  const review = (p: any, kind: 'pen' | 'opeb') => (p && L.penOK(p) ? L.penCalc(kind === 'opeb' ? Object.assign({}, p, { kind: 'opeb' }) : p) : null);
  return {
    core: L.penCore,
    /** Full pension review (funded ratio paths, contributions, hedge ratios, DV01) or null when the plan is incomplete. */
    pension: (d: Client) => review(d && (d as any).pen, 'pen'),
    veba: (d: Client) => review(d && (d as any).opeb, 'opeb'),
    /** Yearly employer contributions for pension + VEBA (gross), as the forecast scenario sees them. */
    contributions(d: Client, o: { eq: number; rate: number; shlen: number; N: number }) {
      const a = d ? (['pen', 'opeb'] as const).map(k => L.cf1((d as any)[k], o)).filter(Boolean) : [];
      if (!a.length) return null; return a[0].map((_: any, t: number) => a.reduce((s: number, x: any) => s + (x[t] || 0), 0));
    },
    /** Contributions above the service cost already inside operating costs: what the forecast adds as a cash outflow. */
    contributionsNet(d: Client, o: { eq: number; rate: number; shlen: number; N: number }) {
      const a = d ? (['pen', 'opeb'] as const).map(k => {
        const c = L.cf1((d as any)[k], o); if (!c) return null; const p = L.pdx((d as any)[k]);
        return c.map((x: number, t: number) => x - (p.status === 'frozen' ? 0 : (+p.sc || 0) * Math.pow(1 + (+p.scg || 0), t)));
      }).filter(Boolean) : [];
      if (!a.length) return null; return a[0].map((_: any, t: number) => a.reduce((s: number, x: any) => s + (x[t] || 0), 0));
    },
  };
}
