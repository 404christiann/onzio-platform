import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// What the test may spend, over all its runs together. The most a call can cost is written down before the call, and
// corrected after it. A run that stops in between keeps the higher number, so the count can be too high, never too low.

export const CAP_USD = 90;

type Line = { call: string; usd: number };

export class Budget {
  private readonly calls = new Map<string, number>();

  /** One run at a time: two would not see each other's calls. */
  constructor(private readonly path: string, private readonly cap = CAP_USD) {
    mkdirSync(dirname(path), { recursive: true });
    if (existsSync(path)) {
      for (const line of readFileSync(path, "utf8").split("\n").filter(Boolean)) {
        const { call, usd } = JSON.parse(line) as Line;
        if (typeof call !== "string" || !Number.isFinite(usd) || usd < 0) throw new Error(`${path} can't be read, so what was spent is unknown`);
        this.calls.set(call, usd);
      }
    }
    try {
      writeFileSync(this.lock, String(process.pid), { flag: "wx" });
    } catch {
      throw new Error(`Another run is going. If there is none, delete ${this.lock}`);
    }
  }

  private get lock() {
    return `${this.path}.lock`;
  }

  get spent(): number {
    return [...this.calls.values()].reduce((sum, usd) => sum + usd, 0);
  }

  private write(line: Line) {
    appendFileSync(this.path, `${JSON.stringify(line)}\n`);
    this.calls.set(line.call, line.usd);
  }

  /** Counts the most this call can cost, or says no when that could go over the cap. */
  reserve(most: number): string | null {
    if (!(most >= 0) || this.spent + most > this.cap) return null;
    const call = crypto.randomUUID();
    this.write({ call, usd: most });
    return call;
  }

  settle(call: string, usd: number) {
    this.write({ call, usd });
  }

  close() {
    rmSync(this.lock, { force: true });
  }
}
