import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  identifier,
  snapshotSchema,
  type DashboardState,
  type Snapshot,
} from "../shared/contracts";

export function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch((error: unknown) => {
      if (!isMissing(error)) throw error;
    });
  }
}

export async function recordIds(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
    if (isMissing(error)) return [];
    throw error;
  });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => entry.name.slice(0, -5))
    .filter((id) => identifier.safeParse(id).success)
    .sort();
}

interface CachedSource {
  fingerprint: string;
  snapshot?: Snapshot;
  problem?: string;
}

export class SourceFiles {
  private readonly cache = new Map<string, CachedSource>();

  constructor(readonly directory: string) {}

  async read(): Promise<DashboardState> {
    const ids = await recordIds(this.directory);
    const records = await Promise.all(ids.map((id) => this.readSource(id)));
    const sources: Snapshot[] = [];
    const problems: DashboardState["problems"] = [];
    const nextCache = new Map<string, CachedSource>();
    for (const [index, record] of records.entries()) {
      if (!record) continue;
      const id = ids[index];
      nextCache.set(id, record);
      if (record.snapshot) sources.push(record.snapshot);
      if (record.problem) problems.push({ id, message: record.problem });
    }
    this.cache.clear();
    for (const [id, record] of nextCache) this.cache.set(id, record);
    return { sources, problems };
  }

  async publish(snapshot: Snapshot): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await writeJson(join(this.directory, `${snapshot.id}.json`), snapshot);
  }

  private async readSource(id: string): Promise<CachedSource | null> {
    const path = join(this.directory, `${id}.json`);
    const previous = this.cache.get(id);
    let fingerprint = "";
    try {
      const info = await stat(path);
      fingerprint = `${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
      if (previous?.fingerprint === fingerprint) return previous;
      if (info.size > 4 * 1024 * 1024) throw new Error("Snapshot exceeds 4 MiB.");
      const snapshot = snapshotSchema.parse(JSON.parse(await readFile(path, "utf8")));
      if (snapshot.id !== id) throw new Error("Snapshot ID must match its filename.");
      return { fingerprint, snapshot };
    } catch (error) {
      if (isMissing(error)) return null;
      const message = error instanceof Error ? error.message : String(error);
      return { fingerprint, snapshot: previous?.snapshot, problem: message.slice(0, 1024) };
    }
  }
}
