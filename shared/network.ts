import { z } from "zod";
import { defineRpc, defineSettings } from "@getpaseo/plugin";
export function ownerOf(handle: string): string | null {
  const match = /^paseo-network:(?:\/\/([a-zA-Z0-9_.-]+)\/)?([^\s/?#]+)$/.exec(handle);
  if (!match || match[2] === "." || match[2] === "..")
    throw new Error("Expected paseo-network:key or paseo-network://serverId/key");
  return match[1] ?? null;
}
export const handleSchema = z
  .string()
  .max(1024)
  .refine((value) => {
    try {
      ownerOf(value);
      return true;
    } catch {
      return false;
    }
  });
export const tagsSchema = z.array(z.string().trim().min(1)).default([]);
export const metaSchema = z.object({
  handle: handleSchema,
  version: z.string(),
  tags: tagsSchema,
  credential: z.boolean(),
  writable: z.boolean(),
  deleted: z.boolean(),
  size: z.number().int().nonnegative(),
  file: z.boolean(),
});
export type Metadata = z.output<typeof metaSchema>;
export const publication = z.object({
  handle: handleSchema,
  text: z.string().optional(),
  path: z.string().optional(),
  tags: tagsSchema,
  credential: z.boolean().default(false),
  writable: z.boolean().default(false),
  expectedVersion: z.string().optional(),
});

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
  file: z.boolean(),
});
export type Upload = z.output<typeof uploadSchema>;
const requestSchema = z.object({
  id: z.uuid(),
  handle: handleSchema,
  op: z.enum(["get", "put"]),
  expected: z.string().optional(),
  upload: uploadSchema.optional(),
});
export type Request = z.output<typeof requestSchema>;
const permitSchema = z.object({
  id: z.uuid(),
  destination: z.string(),
  handle: handleSchema,
  version: z.string(),
});
export type Permit = z.output<typeof permitSchema>;
export const catalog = defineRpc({
  name: "network.catalog",
  input: z.object({}),
  output: z.object({
    self: z.string(),
    instance: z.uuid(),
    tags: tagsSchema,
    objects: z.array(metaSchema),
    requests: z.array(requestSchema),
    approvals: z.array(permitSchema),
  }),
});
export const decide = defineRpc({
  name: "network.decide",
  input: z.object({ permit: permitSchema, allow: z.boolean() }),
  output: z.boolean(),
});
export const begin = defineRpc({
  name: "network.begin",
  input: permitSchema,
  output: z.object({
    state: z.enum(["ready", "pending", "denied"]),
    meta: metaSchema,
    hash: z.string().optional(),
  }),
});
export const endTransfer = defineRpc({
  name: "network.end",
  input: permitSchema,
  output: z.boolean(),
});
export const chunk = defineRpc({
  name: "network.chunk",
  input: z.object({ permit: permitSchema, offset: z.number().int().nonnegative() }),
  output: z.string(),
});
export const finish = defineRpc({
  name: "network.finish",
  input: z.object({
    id: z.uuid(),
    error: z.string().optional(),
    version: z.string().optional(),
    servedBy: z.string().optional(),
  }),
  output: z.boolean(),
});
export const receive = defineRpc({
  name: "network.receive",
  input: z.object({
    id: z.uuid(),
    meta: metaSchema,
    hash: z.string(),
    offset: z.number().int().nonnegative(),
    bytes: z.string(),
    servedBy: z.string().optional(),
  }),
  output: z.number(),
});
export const applyWrite = defineRpc({
  name: "network.update",
  input: z.object({
    id: z.uuid(),
    handle: handleSchema,
    expected: z.string(),
    upload: uploadSchema,
  }),
  output: z.discriminatedUnion("done", [
    z.object({ done: z.literal(true), version: z.string() }),
    z.object({ done: z.literal(false), meta: metaSchema, offset: z.number() }),
  ]),
});
export const writeBody = defineRpc({
  name: "network.outgoing",
  input: z.object({ id: z.uuid(), offset: z.number().int().nonnegative() }),
  output: z.string(),
});
export const CHUNK = 192 * 1024;
export const replica = defineRpc({
  name: "network.replica",
  input: z.object({ handle: handleSchema, version: z.string() }),
  output: z.string().nullable(),
});
export const advertise = defineRpc({
  name: "network.advertise",
  input: z.object({ self: z.string(), tags: tagsSchema, objects: z.array(metaSchema) }),
  output: z.boolean(),
});
