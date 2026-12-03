import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const identifier = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/);
const label = z.string().trim().min(1).max(160);
const text = z.string().max(1024);
const timestamp = z.iso.datetime({ offset: true });
const tone = z.enum(["neutral", "good", "warning", "error"]);

export const cellSchema = z.union([
  text,
  z.number(),
  z.boolean(),
  z.null(),
  z.object({ kind: z.literal("status"), label, tone }),
  z.object({
    kind: z.literal("progress"),
    current: z.number().nonnegative(),
    total: z.number().positive().optional(),
    unit: label.optional(),
  }),
]);

const columnSchema = z.object({ id: identifier, label });
const rowSchema = z.object({ id: identifier, cells: z.record(identifier, cellSchema) });
const uniqueIds = (entries: { id: string }[]) =>
  new Set(entries.map(({ id }) => id)).size === entries.length;
const tableSchema = z.object({
  id: identifier,
  title: label,
  columns: z.array(columnSchema).min(1).max(12).refine(uniqueIds, "Column IDs must be unique."),
  rows: z.array(rowSchema).max(500).refine(uniqueIds, "Row IDs must be unique."),
});

export const snapshotSchema = z.object({
  id: identifier,
  title: label,
  observedAt: timestamp,
  staleAfterSeconds: z.number().int().positive().optional(),
  summary: text.optional(),
  metrics: z
    .array(z.object({ label, value: cellSchema }))
    .max(40)
    .default([]),
  tables: z.array(tableSchema).max(12).refine(uniqueIds, "Table IDs must be unique.").default([]),
});

export const publishSchema = snapshotSchema.partial({ observedAt: true });
export const noticeSchema = z.object({
  id: identifier,
  sourceId: identifier,
  title: label,
  body: z.string().trim().min(1).max(500),
});

const problemSchema = z.object({ id: identifier, message: text });
const stateSchema = z.object({
  sources: z.array(snapshotSchema),
  problems: z.array(problemSchema),
});
const eventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("snapshot"), ...stateSchema.shape }),
  z.object({
    type: z.literal("change"),
    upsert: z.array(snapshotSchema),
    remove: z.array(identifier),
    problems: stateSchema.shape.problems,
  }),
]);

export type Snapshot = z.output<typeof snapshotSchema>;
export type Notice = z.output<typeof noticeSchema>;
export type DashboardState = z.output<typeof stateSchema>;
export type DashboardEvent = z.output<typeof eventSchema>;

export const readDashboard = defineRpc({
  name: "dashboard.read",
  input: z.object({}),
  output: stateSchema,
});

export const watchDashboard = defineSubscription({
  name: "dashboard.watch",
  input: z.object({ revision: z.number().int().nonnegative().optional() }),
  event: eventSchema,
});

export const preferences = defineSettings({
  id: "preferences",
  scope: "host",
  version: 1,
  schema: z.object({ notifications: z.boolean().default(false) }),
});
