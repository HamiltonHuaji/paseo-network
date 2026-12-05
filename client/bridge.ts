import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { z } from "zod";
import type { PluginRpcContract } from "@getpaseo/plugin";
import {
  advertise,
  applyWrite,
  begin,
  catalog,
  chunk,
  decide,
  finish,
  endTransfer,
  ownerOf,
  receive,
  replica,
  writeBody,
  type Metadata,
  type Permit,
} from "../shared/network";

type View = z.output<typeof catalog.output>;
// The npm SDK describes the upstream two-argument call. The fork advertises the
// optional target at runtime; the entry point checks it before starting this bridge.
export type HostRpc = <I extends z.ZodType, O extends z.ZodType>(
  contract: PluginRpcContract<I, O>,
  input: z.input<I> extends Uint8Array ? Uint8Array : z.input<I>,
  target?: { serverId: string },
) => Promise<z.output<O>>;
export async function reconcile(
  rpc: HostRpc,
  hosts: View[],
  alive: () => boolean,
  advertised = new Map<string, string>(),
) {
  const byId = new Map(hosts.map((h) => [h.self, h]));
  const shared = new Map<string, { source: View; meta: Metadata }>();
  for (const source of hosts)
    for (const meta of source.objects) {
      if (ownerOf(meta.handle) || meta.credential) continue;
      const old = shared.get(meta.handle);
      if (!old || old.meta.version < meta.version) shared.set(meta.handle, { source, meta });
    }
  async function copy(source: View, dest: View, meta: Metadata, id: string) {
    const from = { serverId: source.self },
      to = { serverId: dest.self };
    const permit = { id, handle: meta.handle, version: meta.version, destination: dest.self };
    const access = await rpc(begin, permit, from);
    if (access.state === "pending") return;
    if (access.state === "denied") throw new Error("Credential transfer denied");
    if (!access.hash) throw new Error("Missing content checksum");
    let offset = 0;
    do {
      if (!alive()) return;
      const bytes = await rpc(chunk, { permit, offset }, from);
      if (!alive()) return;
      offset = await rpc(
        receive,
        { id, meta: access.meta, hash: access.hash, offset, bytes, servedBy: source.self },
        to,
      );
    } while (offset < meta.size);
    if (meta.credential) await rpc(endTransfer, permit, from);
  }
  const failures: string[] = [];
  for (const dest of hosts) {
    if (!alive()) return;
    const to = { serverId: dest.self };
    const local = new Map(dest.objects.map((m) => [m.handle, m]));
    for (const req of dest.requests) {
      const authority = ownerOf(req.handle);
      let source = authority ? byId.get(authority) : undefined;
      if (!source && req.op === "get") {
        let best = "";
        for (const peer of hosts) {
          const copy = peer.objects.find(
            (m) => m.handle === req.handle && !m.credential && !m.deleted,
          );
          if (copy && copy.version > best) {
            best = copy.version;
            source = peer;
          }
        }
      }
      if (!source) continue;
      try {
        const item = source.objects.find((m) => m.handle === req.handle && !m.deleted);
        if (!item) throw new Error("Object unavailable on authority");
        if (req.op === "put") {
          if (!req.upload || !req.expected) throw new Error("Missing update metadata");
          const from = { serverId: source.self };
          const input = {
            id: req.id,
            expected: req.expected,
            handle: req.handle,
            upload: req.upload,
          };
          let receipt = await rpc(applyWrite, input, from);
          if (!receipt.done) {
            let offset = receipt.offset;
            do {
              if (!alive()) return;
              const bytes = await rpc(writeBody, { id: req.id, offset }, to);
              offset = await rpc(
                receive,
                { id: req.id, meta: receipt.meta, hash: req.upload.hash, offset, bytes },
                from,
              );
            } while (offset < req.upload.size);
            receipt = await rpc(applyWrite, input, from);
          }
          if (!receipt.done) throw new Error("Owner has not committed the update");
          await rpc(finish, { id: req.id, version: receipt.version }, to);
        } else if (!item.credential && item.version === local.get(req.handle)?.version) {
          try {
            await rpc(finish, { id: req.id, version: item.version, servedBy: source.self }, to);
          } catch {
            await copy(source, dest, item, req.id);
          }
        } else await copy(source, dest, item, req.id);
      } catch (e) {
        if (
          e instanceof Error &&
          (e.name === "DaemonConnectionError" ||
            e.message.startsWith("Paseo host is disconnected:"))
        )
          continue;
        await rpc(
          finish,
          { id: req.id, error: e instanceof Error ? e.message : "Transfer failed" },
          to,
        );
      }
    }
    for (const source of hosts) {
      if (source.self === dest.self) continue;
      try {
        const peer = {
          self: source.self,
          tags: source.tags,
          objects: source.objects.filter(
            (m) => !ownerOf(m.handle) || ownerOf(m.handle) === source.self,
          ),
        };
        const key = JSON.stringify([source.self, dest.self]);
        const stamp = JSON.stringify([dest.instance, peer]);
        if (advertised.get(key) !== stamp) {
          await rpc(advertise, peer, to);
          advertised.set(key, stamp);
        }
      } catch (e) {
        failures.push(String(e));
      }
    }
    for (const { source, meta } of shared.values()) {
      if (!alive()) return;
      if ((local.get(meta.handle)?.version ?? "") >= meta.version) continue;
      try {
        const id = await rpc(replica, { handle: meta.handle, version: meta.version }, to);
        if (id) await copy(source, dest, meta, id);
      } catch (e) {
        failures.push(meta.handle + ": " + String(e));
      }
    }
  }
  if (failures.length) throw new Error([...new Set(failures)].join("\n"));
}

export function startBridge(client: PluginClientContext, canTarget: boolean) {
  const rpc: HostRpc = client.rpc;
  const advertised = new Map<string, string>();
  let targets: readonly string[] = [],
    stopped = false,
    busy = false;
  let latest: View[] = [],
    failure = "";
  const listeners = new Set<() => void>();
  const announce = () => {
    for (const f of listeners) f();
  };
  async function tick() {
    if (stopped || busy) return;
    busy = true;
    try {
      // An agent can request an explicitly addressed host before any plugin surface mounts.
      const own = await rpc(catalog, {});
      if (stopped) return;
      if (!canTarget) {
        latest = [own];
        failure = "";
        announce();
        return;
      }
      const ids = [
        ...new Set([own.self, ...targets, ...own.requests.flatMap((r) => ownerOf(r.handle) ?? [])]),
      ];
      const rows = await Promise.allSettled(
        ids.map(async (serverId) => {
          if (serverId === own.self) return own;
          const view = await rpc(catalog, {}, { serverId });
          if (view.self !== serverId) throw new Error("Target identity mismatch");
          return view;
        }),
      );
      if (stopped) return;
      latest = rows.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      failure = rows
        .flatMap((r, i) => (r.status === "rejected" ? [ids[i] + ": " + String(r.reason)] : []))
        .join("\n");
      announce();
      await reconcile(rpc, latest, () => !stopped, advertised);
    } catch (e) {
      failure = e instanceof Error ? e.message : String(e);
      announce();
    } finally {
      busy = false;
    }
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  function startPolling() {
    if (timer !== undefined || stopped) return;
    timer = setInterval(() => void tick(), 4000);
    void tick();
  }
  function stopPolling() {
    clearInterval(timer);
    timer = undefined;
  }
  if (canTarget) startPolling();
  return {
    canTarget,
    answer(permit: Permit, source: string, allow: boolean) {
      if (canTarget) return rpc(decide, { permit, allow }, { serverId: source });
      if (latest[0]?.self !== source || stopped) throw new Error("当前主机已切换");
      return rpc(decide, { permit, allow });
    },
    hosts(ids: readonly string[]) {
      if (canTarget && ids.join(" ") !== targets.join(" ")) {
        targets = ids;
        void tick();
      }
    },
    read: () => ({ hosts: latest, error: failure }),
    refresh: tick,
    subscribe(f: () => void) {
      listeners.add(f);
      if (!canTarget) startPolling();
      return () => {
        listeners.delete(f);
        if (!canTarget && !listeners.size) stopPolling();
      };
    },
    close() {
      stopped = true;
      stopPolling();
      listeners.clear();
    },
  };
}
export type Bridge = ReturnType<typeof startBridge>;
