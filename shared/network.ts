import { z } from "zod";
import { defineRpc, defineSettings } from "@getpaseo/plugin";

function parseResourceUri(uri: string) {
  // A leading // selects the authority form, even when the authority is malformed.
  const match = /^paseo-network:(?:\/\/([a-zA-Z0-9_.-]+)\/|(?!\/\/))([^\s?#]+)$/.exec(uri);
  if (!match) return null;
  const [, owner, key] = match;
  if (key.length > 1024 || key === "." || key === "..") return null;
  return { owner: owner || null, key };
}
function resourceOf(uri: string) {
  const resource = parseResourceUri(uri);
  if (!resource) throw new Error("Expected paseo-network:key or paseo-network://serverId/key");
  return resource;
}
export function ownerOf(uri: string): string | null {
  return resourceOf(uri).owner;
}
export const uriSchema = z.string().refine((uri) => parseResourceUri(uri) !== null);
// localhost is resolved only on the publishing/reading daemon, never on the wire.
export function withAuthority(uri: string, from: string, to: string) {
  const resource = resourceOf(uri);
  return resource.owner === from ? `paseo-network://${to}/${resource.key}` : uri;
}
const peerUri = uriSchema.refine(
  (uri) => parseResourceUri(uri)?.owner !== "localhost",
  "Expected a routable resource URI",
);
export const resourceSource = z.union([
  z.string().describe("Literal UTF-8 content, up to 1 MiB. URI-looking text is literal."),
  z.object({ uri: z.string().describe("Absolute local file: URI or inline data: URI") }).strict(),
]);
export const mimeType = z.string().min(1);
export const tagsSchema = z.array(z.string().trim().min(1)).default([]);
export const metaSchema = z.object({
  uri: uriSchema,
  name: z.string().optional(),
  version: z.string(),
  tags: tagsSchema,
  credential: z.boolean(),
  writable: z.boolean(),
  deleted: z.boolean(),
  size: z.number().int().nonnegative(),
  mimeType,
});
const peerMeta = metaSchema.extend({ uri: peerUri });
export type Metadata = z.output<typeof metaSchema>;
export const publication = z
  .object({
    uri: uriSchema,
    name: z.string().optional(),
    source: resourceSource,
    mimeType: mimeType.optional(),
    tags: tagsSchema,
    credential: z.boolean().default(false),
    writable: z.boolean().default(false),
    expectedVersion: z.string().optional(),
  })
  .strict();

export const preferences = defineSettings({
  id: "host",
  version: 1,
  scope: "host",
  schema: z.object({
    tags: tagsSchema,
    autoApproveFor: z.array(z.string()).default([]),
  }),
});
const uploadSchema = z.object({
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().nonnegative(),
  mimeType,
});
export type Upload = z.output<typeof uploadSchema>;
const requestSchema = z.object({
  id: z.uuid(),
  uri: peerUri,
  op: z.enum(["get", "put"]),
  expected: z.string().optional(),
  upload: uploadSchema.optional(),
});
export type Request = z.output<typeof requestSchema>;
const permitSchema = z.object({
  id: z.uuid(),
  destination: z.string(),
  uri: peerUri,
  version: z.string(),
});
export type Permit = z.output<typeof permitSchema>;
export const catalog = defineRpc({
  name: "network.v2.catalog",
  input: z.object({}),
  output: z.object({
    self: z.string(),
    instance: z.uuid(),
    tags: tagsSchema,
    objects: z.array(peerMeta),
    requests: z.array(requestSchema),
    approvals: z.array(permitSchema),
  }),
});
export const decide = defineRpc({
  name: "network.v2.decide",
  input: z.object({ permit: permitSchema, allow: z.boolean() }),
  output: z.boolean(),
});
export const begin = defineRpc({
  name: "network.v2.begin",
  input: permitSchema,
  output: z.object({
    state: z.enum(["ready", "pending", "denied"]),
    meta: peerMeta,
    hash: z.string().optional(),
  }),
});
export const endTransfer = defineRpc({
  name: "network.v2.end",
  input: permitSchema,
  output: z.boolean(),
});
export const chunk = defineRpc({
  name: "network.v2.chunk",
  input: z.object({ permit: permitSchema, offset: z.number().int().nonnegative() }),
  output: z.string(),
});
export const finish = defineRpc({
  name: "network.v2.finish",
  input: z.object({
    id: z.uuid(),
    error: z.string().optional(),
    version: z.string().optional(),
    servedBy: z.string().optional(),
  }),
  output: z.boolean(),
});
export const receive = defineRpc({
  name: "network.v2.receive",
  input: z.object({
    id: z.uuid(),
    meta: peerMeta,
    hash: z.string(),
    offset: z.number().int().nonnegative(),
    bytes: z.string(),
    servedBy: z.string().optional(),
  }),
  output: z.number(),
});
export const applyWrite = defineRpc({
  name: "network.v2.update",
  input: z.object({
    id: z.uuid(),
    uri: peerUri,
    expected: z.string(),
    upload: uploadSchema,
  }),
  output: z.discriminatedUnion("done", [
    z.object({ done: z.literal(true), version: z.string() }),
    z.object({ done: z.literal(false), meta: peerMeta, offset: z.number() }),
  ]),
});
export const writeBody = defineRpc({
  name: "network.v2.outgoing",
  input: z.object({ id: z.uuid(), offset: z.number().int().nonnegative() }),
  output: z.string(),
});
export const CHUNK = 192 * 1024;
export const replica = defineRpc({
  name: "network.v2.replica",
  input: z.object({ uri: peerUri, version: z.string() }),
  output: z.string().nullable(),
});
export const advertise = defineRpc({
  name: "network.v2.advertise",
  input: z.object({ self: z.string(), tags: tagsSchema, objects: z.array(peerMeta) }),
  output: z.boolean(),
});
