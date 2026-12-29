import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { MAX_LEVEL, PASS_SCORE } from "./rules.ts";
import type { ScenarioId, SoftSpot, TacticId } from "./types.ts";

export interface CallerRecord {
  calls: number;
  best: number | null;
  level: number;
  /** How many calls each trick has worked in. */
  weak: Partial<Record<TacticId, number>>;
  lastScenario: ScenarioId | null;
}

export interface CallSummary {
  score: number | null;
  scenario: ScenarioId;
  worked: TacticId[];
}

export function softSpot({ weak }: CallerRecord): SoftSpot | null {
  const [top] = (Object.entries(weak) as [TacticId, number][]).sort((a, b) => b[1] - a[1]);
  return top ? { tactic: top[0], calls: top[1] } : null;
}

export interface CallerStore {
  get(id: string): CallerRecord;
  record(id: string, call: CallSummary): Promise<CallerRecord>;
}

const fresh = (): CallerRecord => ({ calls: 0, best: null, level: 1, weak: {}, lastScenario: null });

function advance(prev: CallerRecord, { score, scenario, worked }: CallSummary): CallerRecord {
  if (score === null) return prev;
  const weak = { ...prev.weak };
  for (const t of worked) weak[t] = (weak[t] ?? 0) + 1;
  return {
    calls: prev.calls + 1,
    best: Math.max(prev.best ?? 0, score),
    level: score >= PASS_SCORE ? Math.min(MAX_LEVEL, prev.level + 1) : prev.level,
    weak,
    lastScenario: scenario,
  };
}

export class MemoryStore implements CallerStore {
  protected callers = new Map<string, CallerRecord>();
  get(id: string): CallerRecord {
    return { ...fresh(), ...this.callers.get(id) };
  }
  async record(id: string, call: CallSummary): Promise<CallerRecord> {
    const next = advance(this.get(id), call);
    this.callers.set(id, next);
    return next;
  }
}

/** Keeps scores and levels only. Transcripts are never written to disk. */
export class FileStore extends MemoryStore {
  private path: string;
  private writing: Promise<void> = Promise.resolve();

  private constructor(path: string) {
    super();
    this.path = path;
  }

  static async open(path: string): Promise<FileStore> {
    const store = new FileStore(path);
    try {
      store.callers = new Map(Object.entries(JSON.parse(await readFile(path, "utf8"))));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    return store;
  }

  override async record(id: string, call: CallSummary): Promise<CallerRecord> {
    const next = await super.record(id, call);
    this.writing = this.writing.catch(() => {}).then(() => this.save());
    await this.writing;
    return next;
  }

  private async save(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    await writeFile(tmp, JSON.stringify(Object.fromEntries(this.callers), null, 1));
    await rename(tmp, this.path);
  }
}
