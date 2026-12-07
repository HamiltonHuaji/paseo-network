import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { describeContent, Store } from "./server/store";
import { Exchange } from "./server/exchange";
import {
  advertise,
  applyWrite,
  begin,
  catalog,
  chunk,
  decide,
  endTransfer,
  finish,
  uriSchema,
  ownerOf,
  preferences,
  publication,
  resourceSource,
  mimeType,
  receive,
  replica,
  writeBody,
} from "./shared/network";

export default function contribute(server: PluginServerContext) {
  const raw = process.env.PASEO_HOME || join(homedir(), ".paseo");
  const home = raw === "~" ? homedir() : raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw;
  const self =
    process.env.PASEO_SERVER_ID?.trim() || readFileSync(join(home, "server-id"), "utf8").trim();
  const store = new Store(join(home, "plugin-data", "paseo-network", "v2"), self);
  const settings = server.registerSettings(preferences);
  async function config() {
    const state = await settings.read();
    if (state.status !== "ready") throw new Error(state.error);
    return state.values;
  }
  const exchange = new Exchange(store, async (id) => (await config()).autoApproveFor.includes(id));
  const instance = randomUUID();
  server.handle(catalog, async () => ({
    self,
    instance,
    tags: (await config()).tags,
    objects: store.list(true),
    requests: exchange.requests(),
    approvals: exchange.approvals(),
  }));
  server.handle(begin, (input) => exchange.begin(input));
  server.handle(endTransfer, (p) => exchange.end(p));
  server.handle(chunk, ({ permit, offset }) => exchange.chunk(permit, offset));
  server.handle(decide, ({ permit, allow }) => exchange.decide(permit, allow));
  server.handle(receive, (input) =>
    exchange.receive(input.id, input.meta, input.hash, input.offset, input.bytes, input.servedBy),
  );
  server.handle(replica, ({ uri, version }) => exchange.startReplica(uri, version));
  server.handle(finish, ({ id, error, version, servedBy }) =>
    exchange.finish(id, error, version, servedBy),
  );
  server.handle(writeBody, ({ id, offset }) => exchange.outgoing(id, offset));
  server.handle(applyWrite, (input) => exchange.acceptWrite(input));
  const result = (value: unknown) => ({ text: JSON.stringify(value) });
  const tools = [
    defineAgentTool({
      name: "network_put",
      description:
        "Publish a resource at paseo-network://localhost/key or a replicated paseo-network:key. source is literal UTF-8 text (up to 1 MiB) or {uri} for a local file: or inline data: URI. Set credential on host-bound secrets, or writable on host-bound content to allow remote edits.",
      input: publication,
      async execute(input) {
        return result(await store.put(input));
      },
    }),
    defineAgentTool({
      name: "network_update",
      description:
        "Submit text or a local file to a writable object at its owner's observed version. Poll network_result with the returned request ID.",
      input: z.object({
        uri: uriSchema,
        expected: z.string(),
        source: resourceSource,
        mimeType: mimeType.optional(),
      }),
      async execute({ uri, expected, source, mimeType }, { agent }) {
        const owner = ownerOf(uri);
        if (!owner || owner === "localhost" || owner === self)
          throw new Error("Use network_put for local objects");
        return result(
          exchange.queue(agent.id, uri, "put", expected, await describeContent(source, mimeType)),
        );
      },
    }),
    defineAgentTool({
      name: "network_list",
      description:
        "List this daemon's objects and synchronized metadata for peers. Filter by object and host tags independently.",
      input: z.object({ tag: z.string().optional(), hostTag: z.string().optional() }),
      async execute({ tag, hostTag }) {
        const local = { self, tags: (await config()).tags, objects: store.list() };
        return result(
          [local, ...peers.values()]
            .filter((host) => !hostTag || host.tags.includes(hostTag))
            .map((host) => ({
              ...host,
              objects: host.objects.filter((o) => !o.deleted && (!tag || o.tags.includes(tag))),
            })),
        );
      },
    }),
    defineAgentTool({
      name: "network_get",
      description:
        "Read a local or shared object, or request a host-bound version through the App. If its owner is offline, an ordinary cached copy can answer; servedBy identifies the source. Set cached to read an already downloaded version offline. Poll network_result for a remote request.",
      input: z.object({ uri: uriSchema, cached: z.boolean().default(false) }),
      async execute({ uri, cached }, { agent }) {
        const owner = ownerOf(uri);
        if (!owner || owner === "localhost" || owner === self || cached)
          return result(store.read(uri));
        return result(exchange.queue(agent.id, uri, "get"));
      },
    }),
    defineAgentTool({
      name: "network_result",
      description:
        "Collect the result of a pending request. Completed results are consumed once; request IDs expire after ten minutes.",
      input: z.object({ id: z.uuid() }),
      async execute({ id }, { agent }) {
        return result(exchange.result(agent.id, id));
      },
    }),
    defineAgentTool({
      name: "network_delete",
      description:
        "Publish a deletion at the observed version on an authoritative host or shared replica.",
      input: z.object({ uri: uriSchema, version: z.string() }),
      async execute({ uri, version }) {
        store.remove(uri, version);
        return result({ deleted: uri });
      },
    }),
  ];
  const peers = new Map<string, z.output<typeof advertise.input>>();
  server.handle(advertise, (host) => {
    if (host.self !== self) peers.set(host.self, host);
    return true;
  });
  const stop = server.addHook("agent.open.before", async ({ request }) => ({
    ...request,
    tools: [...request.tools, ...tools],
  }));
  const timer = setInterval(() => exchange.clean(), 30_000);
  return () => {
    stop();
    clearInterval(timer);
    exchange.clean(true);
  };
}
