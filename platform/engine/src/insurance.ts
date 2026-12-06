// Insurance company and captive review (statutory surplus under market-and-loss scenarios, IRIS / RBC
// checks). Lifted from the current tool; shares the pension review's market core (CMA, random paths).
import { create } from './insurance.lifted.ts';
import { pensionEngine, type FirmCma } from './pension.ts';

export function insuranceEngine(cma: FirmCma | null) {
  const core = pensionEngine(cma).core;
  const L = create({ IAM: { penCore: core } });
  return {
    /** Review for a client's insurance record, or null when surplus inputs are missing. */
    review(ins: any) { return ins && +ins.A > 0 && +ins.npw > 0 && L.C() ? L.insCalc(ins) : null; },
  };
}
