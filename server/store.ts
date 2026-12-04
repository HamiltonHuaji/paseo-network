import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";

import { join, resolve } from "node:path";
import { CHUNK, metaSchema, ownerOf, publication, type Metadata } from "../shared/network";
import { z } from "zod";

const savedSchema = z.object({
  meta: metaSchema,
  text: z.string().optional(),
  path: z.string().optional(),
  hash: z.string().optional(),
  receipts: z.array(z.object({ id: z.uuid(), version: z.string(), until: z.number() })).optional(),
});
type Saved = z.output<typeof savedSchema>;

function digest(data: Buffer | string) {
  return createHash("sha256").update(data).digest("hex");
}
function fileDigest(path: string) {
  const fd = openSync(path, "r");
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("Publish a regular file");
    const hash = createHash("sha256"),
      chunk = Buffer.alloc(256 * 1024);
    let length = 0;
    for (;;) {
      const n = readSync(fd, chunk);
      if (!n) break;
      hash.update(chunk.subarray(0, n));
      length += n;
    }
    return { size: length, hash: hash.digest("hex") };
  } finally {
    closeSync(fd);
  }
}
export function describeContent(text: string | undefined, path: string | undefined, cwd: string) {
  if ((text === undefined) === (path === undefined))
    throw new Error("Supply text or a local file path");
  const absolute = path === undefined ? undefined : resolve(cwd, path);
  const content = absolute
    ? fileDigest(absolute)
    : { hash: digest(text!), size: Buffer.byteLength(text!) };
  return { text, path: absolute, ...content, file: absolute !== undefined };
}
export function readChunk(entry: { path?: string; text?: string }, size: number, offset: number) {
  if (offset > size) throw new Error("Invalid offset");
  if (entry.text !== undefined)
    return Buffer.from(entry.text)
      .subarray(offset, offset + CHUNK)
      .toString("base64");
  if (!entry.path) throw new Error("Missing object content");
  const fd = openSync(entry.path, "r");
  try {
    const bytes = Buffer.alloc(Math.min(CHUNK, size - offset));
    let read = 0;
    while (read < bytes.length) {
      const count = readSync(fd, bytes, read, bytes.length - read, offset + read);
      if (!count) throw new Error("File changed since publication");
      read += count;
    }
    return bytes.toString("base64");
  } finally {
    closeSync(fd);
  }
}
function atomic(path: string, data: string | Buffer) {
  const tmp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, data, { mode: 0o600, flag: "wx" });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}
export class Store {
  private metadata = new Map<string, Metadata>();
  constructor(
    readonly directory: string,
    readonly self: string,
  ) {
    for (const name of ["records", "cache"])
      mkdirSync(join(directory, name), { mode: 0o700, recursive: true });
    for (const name of readdirSync(join(directory, "records"))) {
      if (!name.endsWith(".json")) continue;
      const entry = savedSchema.parse(
        JSON.parse(readFileSync(join(directory, "records", name), "utf8")),
      );
      this.metadata.set(entry.meta.handle, entry.meta);
    }
    for (const name of readdirSync(join(directory, "cache"))) {
      if (name.endsWith(".part")) rmSync(join(directory, "cache", name));
    }
  }
  recordPath(handle: string) {
    return join(this.directory, "records", digest(handle) + ".json");
  }
  load(handle: string): Saved | undefined {
    const path = this.recordPath(handle);
    if (!existsSync(path)) return;
    const entry = savedSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    if (entry.meta.handle !== handle) throw new Error("Stored handle mismatch");
    return entry;
  }
  save(entry: Saved) {
    atomic(this.recordPath(entry.meta.handle), JSON.stringify(entry));
    this.metadata.set(entry.meta.handle, entry.meta);
  }
  list() {
    return [...this.metadata.values()];
  }
  version(handle: string) {
    return this.metadata.get(handle)?.version;
  }
  next(handle: string) {
    const previous = this.version(handle);
    const clock = Math.max(Date.now(), previous ? Number(previous.split("-")[0]) + 1 : 0);
    return String(clock).padStart(16, "0") + "-" + this.self;
  }
  put(input: z.output<typeof publication>, cwd: string) {
    const owner = ownerOf(input.handle);
    if (owner !== null && owner !== this.self)
      throw new Error("Write must reach the authoritative host");
    if (input.credential && !owner) throw new Error("Credentials require a host-bound handle");
    const previous = this.load(input.handle);
    const receipts = previous?.receipts?.filter((r) => r.until > Date.now()) ?? [];
    if (input.expectedVersion !== undefined && previous?.meta.version !== input.expectedVersion)
      throw new Error("Version conflict");
    if (previous && previous.meta.credential !== input.credential)
      throw new Error("Use a new handle to change credential status");
    const content = describeContent(input.text, input.path, cwd);
    const { path } = content;
    const meta = {
      handle: input.handle,
      version: this.next(input.handle),
      tags: [...new Set(input.tags)],
      credential: input.credential,
      writable: input.writable,
      deleted: false,
      size: content.size,
      file: !!path,
    };
    this.save({ meta, text: input.text, path, hash: content.hash, receipts });
    return meta;
  }
  credentialBytes(entry: Saved) {
    const data = entry.path ? readFileSync(entry.path) : Buffer.from(entry.text ?? "");
    if (digest(data) !== entry.hash)
      throw new Error("Credential changed; republish before transfer");
    return data;
  }
  install(meta: Metadata, hash: string, temp: string, requestId?: string) {
    if (meta.credential) throw new Error("Credentials cannot be cached");
    const receipts = this.load(meta.handle)?.receipts?.filter((r) => r.until > Date.now()) ?? [];
    if (requestId)
      receipts.push({ id: requestId, version: meta.version, until: Date.now() + 10 * 60_000 });
    if (meta.deleted) {
      this.save({ meta });
      return;
    }
    if (meta.file) {
      const path = join(this.directory, "cache", digest(meta.handle + "\n" + meta.version));
      renameSync(temp, path);
      this.save({ meta, path, hash, receipts });
    } else this.save({ meta, hash, text: readFileSync(temp, "utf8"), receipts });
  }
  remove(handle: string, expectedVersion: string) {
    const owner = ownerOf(handle),
      entry = this.load(handle);
    if (owner !== null && owner !== this.self) throw new Error("Delete on the authoritative host");
    if (!entry || entry.meta.version !== expectedVersion) throw new Error("Version conflict");
    this.save({
      meta: { ...entry.meta, deleted: true, size: 0, version: this.next(handle) },
      receipts: entry.receipts,
    });
  }
  read(handle: string) {
    const entry = this.load(handle);
    if (!entry || entry.meta.deleted) throw new Error("Object unavailable");
    if (entry.path && fileDigest(entry.path).hash !== entry.hash)
      throw new Error("File changed since publication; republish it");
    return { meta: entry.meta, ...(entry.path ? { path: entry.path } : { text: entry.text }) };
  }
}
