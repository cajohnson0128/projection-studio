// JSON for engine results. Some figures are legitimately infinite (e.g. debt coverage with no debt) or
// undefined; plain JSON would turn them into null and lose the meaning, so they travel as the strings
// "Infinity", "-Infinity" and "NaN". fromJson turns them back into numbers.
export const toJson = (x: unknown) => JSON.stringify(x, (_k, v) => (typeof v === 'number' && !isFinite(v) ? String(v) : v));
export const fromJson = (s: string) => JSON.parse(s, (_k, v) => (v === 'Infinity' ? Infinity : v === '-Infinity' ? -Infinity : v === 'NaN' ? NaN : v));
