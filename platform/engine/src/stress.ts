// Historical-factor stress tests: each asset class's estimated move for a one-standard-move shock in
// global stocks, credit spreads, commodities and the 10-year Treasury yield (from monthly history).
// The factor table is market data supplied per firm (today: 10 years of public index history).

export interface StressTable { shocks: [string, string, number, string, string][]; imp: Record<string, number[]>; ref: number[] }

/** Drop factors the display leaves out (the tool hides the inflation-expectations factor). */
export function displayable(T: StressTable, hide = ['inf']): StressTable {
  const K = T.shocks.map((_, i) => i).filter(i => !hide.includes(T.shocks[i][0]));
  const imp: Record<string, number[]> = {}; for (const k of Object.keys(T.imp)) imp[k] = K.map(i => T.imp[k][i]);
  return { shocks: K.map(i => T.shocks[i]), imp, ref: K.map(i => T.ref[i]) };
}

/** Weighted impact for a mix given as class weights; classes without data are listed and left out of coverage. */
export function stressOf(sub: { id: string; n: string; w: number }[], T: StressTable, aliases: Record<string, [string, number][]> = {}) {
  const K = T.shocks.length, v = Array(K).fill(0), miss: string[] = []; let cov = 0;
  sub.forEach(x => {
    let pp: [string, number][] = T.imp[x.id] ? [[x.id, 1]] : aliases[x.id] || [];
    pp = pp.filter(([id]) => T.imp[id]);
    if (!pp.length) { miss.push(x.n); return; }
    cov += x.w; pp.forEach(([id, f]) => T.imp[id].forEach((d, i) => (v[i] += x.w * f * d)));
  });
  return { v, cov, miss };
}
