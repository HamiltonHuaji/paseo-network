import { createHash, randomUUID } from "node:crypto";
import { closeSync, openSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import {
  CHUNK,
  ownerOf,
  type Metadata,
  type Permit,
  type Request,
  type Upload,
} from "../shared/network";
import { describeContent, readChunk, type Store } from "./store";

interface Incoming {
  meta: Metadata;
  hash: string;
  bytes: number;
  digest: ReturnType<typeof createHash>;
  path?: string;
  chunks?: Buffer[];
}
interface Job {
  request: Request;
  agent?: string;
  expires: number;
  content?: ReturnType<typeof describeContent>;
  write?: { expected: string; meta: Metadata; hash: string };
  incoming?: Incoming;
  result?: { value?: unknown; error?: string };
}
const lifetime = 10 * 60_000;
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
export class Exchange {
  private jobs = new Map<string, Job>();
  private permits = new Map<
    string,
    { permit: Permit; state: "ready" | "pending" | "denied"; expires: number }
  >();
  constructor(
    readonly store: Store,
    private exempt: (destination: string) => Promise<boolean>,
  ) {}
  requests() {
    return [...this.jobs.values()].filter((j) => j.agent && !j.result).map((j) => j.request);
  }
  approvals() {
    return [...this.permits.values()]
      .filter(
        (p) =>
          p.state === "pending" &&
          p.expires > Date.now() &&
          this.store.version(p.permit.handle) === p.permit.version,
      )
      .map((p) => p.permit);
  }
  clean(all = false) {
    for (const [id, p] of this.permits) if (all || p.expires <= Date.now()) this.permits.delete(id);
    for (const [id, j] of this.jobs)
      if (all || j.expires <= Date.now()) {
        this.discard(j);
        this.jobs.delete(id);
      }
  }
  private discard(j: Job) {
    if (j.incoming?.path) rmSync(j.incoming.path, { force: true });
    delete j.incoming;
  }
  queue(
    agent: string,
    handle: string,
    op: "get" | "put",
    expected?: string,
    content?: ReturnType<typeof describeContent>,
  ) {
    const upload = content
      ? { hash: content.hash, file: content.file, size: content.size }
      : undefined;
    const request = { id: randomUUID(), handle, op, expected, upload };
    this.jobs.set(request.id, { request, agent, content, expires: Date.now() + lifetime });
    return { requestId: request.id, status: "pending" };
  }
  result(agent: string, id: string) {
    const job = this.jobs.get(id);
    check(job && job.agent === agent, "Unknown or expired request");
    if (!job.result) return { status: "pending" };
    this.jobs.delete(id);
    if (job.result.error) throw new Error(job.result.error);
    return job.result.value;
  }
  outgoing(id: string, offset: number) {
    const job = this.jobs.get(id);
    check(job?.content, "Unknown write");
    return readChunk(job.content, job.content.size, offset);
  }
  acceptWrite(input: { id: string; handle: string; expected: string; upload: Upload }) {
    const { id, handle, expected, upload } = input;
    const entry = this.store.load(handle);
    check(ownerOf(handle) === this.store.self && entry, "Object unavailable on authority");
    const receipt = entry.receipts?.find((r) => r.id === id && r.until > Date.now());
    if (receipt) return { done: true as const, version: receipt.version };
    check(
      entry.meta.writable && !entry.meta.credential && !entry.meta.deleted,
      "Remote updates disabled",
    );
    check(entry.meta.version === expected, "Version conflict");
    const existing = this.jobs.get(id);
    if (existing) {
      check(
        existing.write?.expected === expected &&
          existing.write.hash === upload.hash &&
          existing.request.handle === handle,
        "Request mismatch",
      );
      return {
        done: false as const,
        meta: existing.write.meta,
        offset: existing.incoming?.bytes ?? 0,
      };
    }
    const meta = {
      ...entry.meta,
      size: upload.size,
      file: upload.file,
      version: this.store.next(handle),
    };
    this.jobs.set(id, {
      request: { id, op: "get", handle },
      write: { expected, meta, hash: upload.hash },
      expires: Date.now() + lifetime,
    });
    return { done: false as const, meta, offset: 0 };
  }
  finish(id: string, error?: string, version?: string, servedBy?: string) {
    const j = this.jobs.get(id);
    if (!j || j.result) return false;
    this.discard(j);
    if (error) j.result = { error };
    else if (j.request.op === "put" && version)
      j.result = { value: { handle: j.request.handle, version } };
    else {
      const cached = this.store.load(j.request.handle);
      check(
        cached && !cached.meta.credential && cached.meta.version === version,
        "Cache version mismatch",
      );
      j.result = { value: { ...this.store.read(j.request.handle), servedBy } };
    }
    return true;
  }
  startReplica(handle: string, version: string) {
    check(!ownerOf(handle), "Only shared objects replicate");
    if ((this.store.load(handle)?.meta.version ?? "") >= version) return null;
    const existing = [...this.jobs.values()].find(
      (j) => !j.agent && !j.write && j.request.handle === handle && j.request.expected === version,
    );
    if (existing) return existing.request.id;
    const request = { id: randomUUID(), handle, op: "get" as const, expected: version };
    this.jobs.set(request.id, { request, expires: Date.now() + lifetime });
    return request.id;
  }
  private entry(permit: Permit) {
    const entry = this.store.load(permit.handle);
    check(entry && entry.meta.version === permit.version, "Object version changed");
    check(
      !entry.meta.credential || ownerOf(permit.handle) === this.store.self,
      "Ask the authoritative host",
    );
    return entry;
  }
  private key(p: Permit) {
    return JSON.stringify([p.id, p.destination, p.handle, p.version]);
  }
  decide(permit: Permit, allow: boolean) {
    const p = this.permits.get(this.key(permit));
    if (!p || p.state !== "pending" || p.expires <= Date.now()) return false;
    this.entry(permit);
    p.state = allow ? "ready" : "denied";
    return true;
  }
  end(permit: Permit) {
    const p = this.permits.get(this.key(permit));
    if (!p) return false;
    p.state = "denied";
    return true;
  }
  async begin(permit: Permit) {
    const entry = this.entry(permit);
    if (entry.meta.credential) {
      const key = this.key(permit);
      let p = this.permits.get(key);
      if (!p || p.expires <= Date.now()) {
        const auto = await this.exempt(permit.destination);
        this.entry(permit);
        p = this.permits.get(key);
        if (!p || p.expires <= Date.now()) {
          p = { permit, state: auto ? "ready" : "pending", expires: Date.now() + lifetime };
          this.permits.set(key, p);
        }
      }
      if (p.state !== "ready") return { state: p.state, meta: entry.meta };
    }
    return {
      state: "ready" as const,
      meta: entry.meta,
      hash: entry.hash ?? createHash("sha256").digest("hex"),
    };
  }
  chunk(permit: Permit, offset: number) {
    const entry = this.entry(permit);
    if (entry.meta.credential) {
      const p = this.permits.get(this.key(permit));
      check(
        p?.state === "ready" && p.expires > Date.now(),
        "Credential transfer requires approval",
      );
    }
    check(offset <= entry.meta.size, "Invalid offset");
    if (entry.meta.deleted) return "";
    // Verify external credential bytes before disclosure, including changes since approval.
    if (entry.meta.credential && entry.path) {
      const buffer = this.store.credentialBytes(entry);
      return buffer.subarray(offset, offset + CHUNK).toString("base64");
    }
    return readChunk(entry, entry.meta.size, offset);
  }
  receive(
    id: string,
    meta: Metadata,
    hash: string,
    offset: number,
    encoded: string,
    servedBy?: string,
  ) {
    const job = this.jobs.get(id);
    if (!job) {
      const saved = this.store.load(meta.handle);
      if (saved?.receipts?.some((r) => r.id === id && r.version === meta.version)) return meta.size;
      // Two clients may finish the same replica after the first removed its job.
      if (!ownerOf(meta.handle) && saved && saved.meta.version >= meta.version) return meta.size;
    }
    check(
      job && job.request.op === "get" && job.request.handle === meta.handle,
      "Unexpected transfer",
    );
    if (job.result) return meta.size;
    const owner = ownerOf(meta.handle);
    if (job.write) {
      check(
        owner === this.store.self &&
          hash === job.write.hash &&
          job.write.meta.version === meta.version,
        "Invalid update",
      );
      meta = job.write.meta;
      check(this.store.load(meta.handle)?.meta.version === job.write.expected, "Version conflict");
    } else check(owner !== this.store.self, "Cannot replace an authoritative object");
    check(
      job.agent ||
        job.write ||
        (!owner && !meta.credential && job.request.expected === meta.version),
      "Unexpected replica",
    );
    check(!meta.credential || owner, "Shared credentials are unavailable");
    check(encoded.length <= (CHUNK * 4) / 3 && /^[0-9a-f]{64}$/.test(hash), "Invalid transfer");
    let incoming = job.incoming;
    if (incoming && (incoming.meta.version !== meta.version || incoming.hash !== hash)) {
      this.discard(job);
      incoming = undefined;
    }
    if (!incoming) {
      if (offset !== 0) return 0;
      incoming = { meta, hash, bytes: 0, digest: createHash("sha256") };
      if (meta.credential) {
        incoming.chunks = [];
      } else {
        incoming.path = join(this.store.directory, "cache", id + ".part");
        const fd = openSync(incoming.path, "w", 0o600);
        closeSync(fd);
      }
      job.incoming = incoming;
    }
    if (
      meta.credential !== incoming.meta.credential ||
      meta.file !== incoming.meta.file ||
      meta.size !== incoming.meta.size
    )
      throw new Error("Metadata changed during transfer");
    if (offset !== incoming.bytes) return incoming.bytes;
    const bytes = Buffer.from(encoded, "base64");
    check(bytes.length === Math.min(CHUNK, meta.size - offset), "Incomplete transfer chunk");
    if (incoming.path) {
      const fd = openSync(incoming.path, "a");
      try {
        let pos = 0;
        while (pos < bytes.length) pos += writeSync(fd, bytes, pos, bytes.length - pos);
      } finally {
        closeSync(fd);
      }
    } else incoming.chunks!.push(bytes);
    incoming.digest.update(bytes);
    incoming.bytes += bytes.length;
    job.expires = Date.now() + lifetime;
    if (incoming.bytes === meta.size) {
      if (incoming.digest.digest("hex") !== hash) {
        this.discard(job);
        throw new Error("Content changed since publication; republish the file");
      }
      try {
        if (meta.credential) {
          const data = Buffer.concat(incoming.chunks!);
          job.result = {
            value: meta.file
              ? { meta, base64: data.toString("base64") }
              : { meta, text: data.toString("utf8") },
          };
        } else {
          const existing = this.store.load(meta.handle);
          if (
            !existing ||
            existing.meta.version < meta.version ||
            (job.agent && existing.meta.version === meta.version)
          )
            this.store.install(meta, hash, incoming.path!, job.write ? id : undefined);
          if (job.agent)
            job.result = meta.deleted
              ? { error: "Object was deleted" }
              : { value: { ...this.store.read(meta.handle), servedBy } };
        }
      } finally {
        this.discard(job);
      }
      if (!job.agent) this.jobs.delete(id);
    }
    return incoming.bytes;
  }
}
