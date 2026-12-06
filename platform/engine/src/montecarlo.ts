// Portfolio Monte Carlo with spending: lognormal yearly returns, spending a percent of a trailing average,
// fixed seed so results repeat exactly. Ported from the current tool's mcRun (Portfolio proposal module).

export interface McPortfolio { n: string; c?: string; r: number; v: number; cost: number }
export interface McOptions { yrs: number; n: number; pct: number; infl: number; start: number; h0?: number[]; nAvg?: number }
export const MC_SEED = 20261201;

/** Small fast seeded generator (mulberry32), identical to the tool's. */
export function rng32(a: number) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function monteCarlo(ps: McPortfolio[], o: McOptions) {
  const Y = o.yrs, N = o.n, rnd = rng32(MC_SEED), Z = new Float64Array(N * Y);
  for (let k = 0; k < N * Y; k += 2) {
    const u = Math.max(rnd(), 1e-12), v = rnd(), R = Math.sqrt(-2 * Math.log(u));
    Z[k] = R * Math.cos(2 * Math.PI * v); if (k + 1 < N * Y) Z[k + 1] = R * Math.sin(2 * Math.PI * v);
  }
  const q = (a: Float64Array, p: number) => { const s = Float64Array.from(a).sort(), i = (s.length - 1) * p, l = Math.floor(i); return s[l] + (s[Math.min(l + 1, s.length - 1)] - s[l]) * (i - l); };
  const real = o.start * Math.pow(1 + o.infl, Y), hist = o.h0 && o.h0.length ? o.h0 : [1], NA = o.nAvg || 3;
  return ps.map(p => {
    const mu = p.r - p.cost, s2 = Math.log(1 + p.v * p.v / ((1 + mu) * (1 + mu))), lm = Math.log(1 + mu) - s2 / 2, sg = Math.sqrt(s2);
    const P = Array.from({ length: Y + 1 }, () => new Float64Array(N)), end = new Float64Array(N), spT = new Float64Array(N);
    let keep = 0, dd = 0; const h0 = hist.map(x => x * o.start);
    for (let n = 0; n < N; n++) {
      let v = o.start, sp = 0, low = v; const h = h0.slice(); P[0][n] = v;
      for (let t = 1; t <= Y; t++) {
        const b = h.slice(-NA), s = o.pct * b.reduce((a, x) => a + x, 0) / b.length;
        v = v * Math.exp(lm + sg * Z[n * Y + t - 1]); const take = Math.min(s, v); v -= take; sp += take; h.push(v); P[t][n] = v; if (v < low) low = v;
      }
      end[n] = v; spT[n] = sp; if (v >= real) keep++; if (low < 0.75 * o.start) dd++;
    }
    return {
      n: p.n, c: p.c, band: P.map(a => [0.05, 0.25, 0.5, 0.75, 0.95].map(x => q(a, x))), endMed: q(end, 0.5), end5: q(end, 0.05), end95: q(end, 0.95),
      pKeep: keep / N, pDD: dd / N, spMed: q(spT, 0.5), sp5: q(spT, 0.05),
      first: o.pct * o.start * (hist.slice(-NA).reduce((a, x, _, A) => a + x / A.length, 0)),
    };
  });
}
