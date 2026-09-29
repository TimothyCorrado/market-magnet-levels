// Per-browser observations only. No historical inference is invented when the app was not open.
export type BoundarySample = { ts: string; down: number | null; up: number | null };
const key = (inst: string, date: string) => `spread-boundaries:${inst}:${date}`;
export function recordBoundary(inst: string, date: string, sample: BoundarySample): BoundarySample[] {
  try {
    const storageKey = key(inst, date);
    const old = JSON.parse(localStorage.getItem(storageKey) ?? "[]") as BoundarySample[];
    const history = Array.isArray(old) ? old.filter((x) => x && Number.isFinite(Date.parse(x.ts))) : [];
    const last = history.at(-1);
    if (!last || (last.down !== sample.down || last.up !== sample.up) && Date.parse(sample.ts) > Date.parse(last.ts)) {
      history.push(sample);
      localStorage.setItem(storageKey, JSON.stringify(history.slice(-48)));
    }
    return history.slice(-48);
  } catch { return []; }
}
