import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  statSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isUtf8 } from "node:buffer";
import {
  CHUNK,
  metaSchema,
  ownerOf,
  publication,
  resourceSource,
  withAuthority,
  type Metadata,
} from "../shared/network";
import { z } from "zod";

const savedSchema = z.object({
  meta: metaSchema,
  body: z.string().optional(),
  stamp: z.string().optional(),
  path: z.string().optional(),
  hash: z.string().optional(),
  receipts: z.array(z.object({ id: z.uuid(), version: z.string(), until: z.number() })).optional(),
});
type Saved = z.output<typeof savedSchema>;

function digest(data: Buffer | string) {
  return createHash("sha256").update(data).digest("hex");
}
const INLINE_LIMIT = 1024 * 1024;
function stamp(stat: { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint }) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}
function fileDigest(path: string) {
  const fd = openSync(path, "r");
  try {
    const before = fstatSync(fd, { bigint: true });
    if (!before.isFile()) throw new Error("Expected a regular file");
    const hash = createHash("sha256"),
      chunk = Buffer.alloc(256 * 1024);
    for (;;) {
      const n = readSync(fd, chunk);
      if (!n) break;
      hash.update(chunk.subarray(0, n));
    }
    const signature = stamp(before);
    if (stamp(fstatSync(fd, { bigint: true })) !== signature)
      throw new Error("File changed during read");
    return { size: Number(before.size), hash: hash.digest("hex"), stamp: signature };
  } finally {
    closeSync(fd);
  }
}
export async function describeContent(
  source: z.output<typeof resourceSource>,
  declaredType?: string,
) {
  let bytes: Buffer;
  let mimeType = declaredType ?? "text/plain;charset=utf-8";
  if (typeof source === "string") {
    if (Buffer.byteLength(source) > INLINE_LIMIT) throw new Error("Inline source exceeds 1 MiB");
    bytes = Buffer.from(source);
  } else {
    const ref = new URL(source.uri);
    if (ref.protocol === "file:") {
      if (ref.search || ref.hash || !/^file:\/\//i.test(source.uri))
        throw new Error("Expected an absolute file URI");
      const path = fileURLToPath(ref);
      return { path, ...fileDigest(path), mimeType: declaredType ?? "application/octet-stream" };
    }
    if (ref.protocol !== "data:") throw new Error("Expected a file: or data: source URI");
    const response = await fetch(ref);
    bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > INLINE_LIMIT) throw new Error("Inline source exceeds 1 MiB");
    mimeType = declaredType ?? response.headers.get("content-type") ?? "application/octet-stream";
  }
  return { body: bytes.toString("base64"), hash: digest(bytes), size: bytes.length, mimeType };
}
function textual(mimeType: string) {
  const type = mimeType.split(";")[0].trim().toLowerCase();
  return type.startsWith("text/") || type === "application/json" || type.endsWith("+json");
}
export function resourceValue(meta: Metadata, bytes: Buffer) {
  return textual(meta.mimeType) && isUtf8(bytes)
    ? { text: bytes.toString("utf8") }
    : { blob: bytes.toString("base64") };
}
export function readChunk(entry: { path?: string; body?: string }, size: number, offset: number) {
  if (offset > size) throw new Error("Invalid offset");
  if (entry.body !== undefined)
    return Buffer.from(entry.body, "base64")
      .subarray(offset, offset + CHUNK)
      .toString("base64");
  if (!entry.path) throw new Error("Missing object content");
  const fd = openSync(entry.path, "r");
  try {
    const bytes = Buffer.alloc(Math.min(CHUNK, size - offset));
    let read = 0;
    while (read < bytes.length) {
      const count = readSync(fd, bytes, read, bytes.length - read, offset + read);
      if (!count) throw new Error("File changed during transfer");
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
  private bindings = new Map<string, { path: string; stamp: string }>();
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
      this.index(entry);
    }
    for (const name of readdirSync(join(directory, "cache"))) {
      if (name.endsWith(".part")) rmSync(join(directory, "cache", name));
    }
  }
  private index(entry: Saved) {
    this.metadata.set(entry.meta.uri, entry.meta);
    if (entry.path && entry.stamp)
      this.bindings.set(entry.meta.uri, { path: entry.path, stamp: entry.stamp });
    else this.bindings.delete(entry.meta.uri);
  }
  private key(uri: string) {
    return withAuthority(uri, this.self, "localhost");
  }
  private recordPath(key: string) {
    return join(this.directory, "records", digest(key) + ".json");
  }
  private stored(key: string): Saved | undefined {
    const path = this.recordPath(key);
    if (!existsSync(path)) return;
    const entry = savedSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    if (entry.meta.uri !== key) throw new Error("Stored resource URI mismatch");
    return entry;
  }
  private refresh(key: string) {
    const binding = this.bindings.get(key);
    if (!binding || stamp(statSync(binding.path, { bigint: true })) === binding.stamp) return;
    const entry = this.stored(key)!;
    const content = fileDigest(binding.path);
    if (content.hash !== entry.hash) {
      entry.meta = { ...entry.meta, version: this.next(key), size: content.size };
    }
    this.save({ ...entry, hash: content.hash, stamp: content.stamp });
  }
  load(uri: string): Saved | undefined {
    const key = this.key(uri);
    this.refresh(key);
    const entry = this.stored(key);
    if (entry) entry.meta.uri = uri;
    return entry;
  }
  private save(entry: Saved) {
    const key = this.key(entry.meta.uri);
    const stored = { ...entry, meta: { ...entry.meta, uri: key } };
    atomic(this.recordPath(key), JSON.stringify(stored));
    this.index(stored);
  }
  list(forPeers = false) {
    const objects: Metadata[] = [];
    for (const key of this.metadata.keys()) {
      try {
        this.refresh(key);
      } catch (error) {
        // An offline mount cannot serve bytes. Keep its binding for the next poll.
        if (!this.bindings.has(key)) throw error;
        continue;
      }
      const meta = this.metadata.get(key)!;
      objects.push(forPeers ? { ...meta, uri: withAuthority(key, "localhost", this.self) } : meta);
    }
    return objects;
  }
  version(uri: string) {
    return this.metadata.get(this.key(uri))?.version;
  }
  next(uri: string) {
    const previous = this.version(uri);
    const clock = Math.max(Date.now(), previous ? Number(previous.split("-")[0]) + 1 : 0);
    return String(clock).padStart(16, "0") + "-" + this.self;
  }
  async put(input: z.output<typeof publication>) {
    const owner = ownerOf(input.uri);
    if (owner !== null && owner !== this.self && owner !== "localhost")
      throw new Error("Write must reach the authoritative host");
    if (input.credential && !owner) throw new Error("Credentials require a host-bound URI");
    const { size, mimeType, ...content } = await describeContent(input.source, input.mimeType);
    const key = this.key(input.uri);
    const previous = input.expectedVersion === undefined ? this.stored(key) : this.load(key);
    const receipts = previous?.receipts?.filter((r) => r.until > Date.now()) ?? [];
    if (input.expectedVersion !== undefined && previous?.meta.version !== input.expectedVersion)
      throw new Error("Version conflict");
    if (previous && previous.meta.credential !== input.credential)
      throw new Error("Use a new URI to change credential status");
    const meta = {
      uri: key,
      name: input.name,
      version: this.next(input.uri),
      tags: [...new Set(input.tags)],
      credential: input.credential,
      writable: input.writable,
      deleted: false,
      size,
      mimeType,
    };
    this.save({
      meta,
      ...content,
      receipts,
    });
    return meta;
  }
  credentialBytes(entry: Saved) {
    const data = entry.path ? readFileSync(entry.path) : Buffer.from(entry.body ?? "", "base64");
    if (digest(data) !== entry.hash) throw new Error("Credential changed during transfer");
    return data;
  }
  install(meta: Metadata, hash: string, temp: string, requestId?: string) {
    if (meta.credential) throw new Error("Credentials cannot be cached");
    const receipts = this.load(meta.uri)?.receipts?.filter((r) => r.until > Date.now()) ?? [];
    if (requestId)
      receipts.push({ id: requestId, version: meta.version, until: Date.now() + 10 * 60_000 });
    if (meta.deleted) {
      this.save({ meta });
      return;
    }
    const path = join(this.directory, "cache", digest(this.key(meta.uri) + "\n" + meta.version));
    renameSync(temp, path);
    this.save({ meta, path, hash, receipts });
  }
  remove(uri: string, expectedVersion: string) {
    const owner = ownerOf(uri);
    if (owner !== null && owner !== this.self && owner !== "localhost")
      throw new Error("Delete on the authoritative host");
    const key = this.key(uri);
    try {
      this.refresh(key);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const entry = this.stored(key);
    if (!entry || entry.meta.version !== expectedVersion) throw new Error("Version conflict");
    this.save({
      meta: { ...entry.meta, deleted: true, size: 0, version: this.next(uri) },
      receipts: entry.receipts,
    });
  }
  read(uri: string) {
    const entry = this.load(uri);
    if (!entry || entry.meta.deleted) throw new Error("Object unavailable");
    if (entry.path && (entry.meta.size > INLINE_LIMIT || !textual(entry.meta.mimeType))) {
      if (!entry.stamp && fileDigest(entry.path).hash !== entry.hash)
        throw new Error("Cache checksum mismatch");
      return { meta: entry.meta, path: entry.path };
    }
    const bytes = entry.path ? readFileSync(entry.path) : Buffer.from(entry.body ?? "", "base64");
    if (digest(bytes) !== entry.hash) throw new Error("File changed during read");
    return { meta: entry.meta, ...resourceValue(entry.meta, bytes) };
  }
}
