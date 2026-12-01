/** Host path ranking, with the same windows and margins as iOS PathTimes. */
export class PathTimes {
  private samples: Map<string, number[]> = new Map();
  private failures: Map<string, number[]> = new Map();

  sample(key: string, ms: number): boolean {
    if (!Number.isFinite(ms) || ms < 0) return false;
    const before = this.rtt(key);
    const kept = this.samples.get(key) ?? [];
    kept.push(ms);
    this.samples.set(key, kept.slice(-5));
    return before !== undefined && ms > before * 2;
  }

  failed(key: string): void {
    const kept = (this.failures.get(key) ?? []).filter((at: number): boolean => Date.now() - at < 600000);
    kept.push(Date.now());
    this.failures.set(key, kept);
  }

  rtt(key: string): number | undefined {
    const values = this.samples.get(key)?.slice().sort((a: number, b: number): number => a - b);
    if (values === undefined || values.length === 0) return undefined;
    const mid = Math.floor(values.length / 2);
    return values.length % 2 === 1 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  }

  score(key: string): number {
    const rtt = this.rtt(key);
    if (rtt === undefined) return Infinity;
    const failures = (this.failures.get(key) ?? []).filter((at: number): boolean => Date.now() - at < 600000);
    return rtt * 2 ** Math.min(3, failures.length) / (key.startsWith('direct ') ? 1.2 : 1);
  }

  shouldMove(from: string, to: string, failing: boolean): boolean {
    if (from === to) return false;
    if (failing) return true;
    const current = this.rtt(from);
    const next = this.rtt(to);
    return next !== undefined && (current === undefined || next <= current * 0.7);
  }
}
