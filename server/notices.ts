import type { PluginNotifications } from "@getpaseo/plugin/server";
import { createHash } from "node:crypto";
import { mkdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { noticeSchema, type Notice } from "../shared/contracts";
import { isMissing, recordIds, writeJson } from "./files";

function noticeKey(notice: Notice): string {
  return createHash("sha256").update(notice.sourceId).update("/").update(notice.id).digest("hex");
}

export class NoticeQueue {
  readonly pending: string;
  private readonly delivered: string;

  constructor(
    root: string,
    private readonly notifications: PluginNotifications,
  ) {
    this.pending = join(root, "notices");
    this.delivered = join(root, "delivered");
  }

  async enqueue(notice: Notice): Promise<void> {
    await mkdir(this.pending, { recursive: true, mode: 0o700 });
    await writeJson(join(this.pending, `${noticeKey(notice)}.json`), notice);
  }

  async deliver(signal: AbortSignal): Promise<void> {
    const files = await recordIds(this.pending);
    if (files.length === 0) return;
    await mkdir(this.delivered, { recursive: true, mode: 0o700 });
    for (const id of files) {
      if (signal.aborted) return;
      const path = join(this.pending, `${id}.json`);
      try {
        const notice = noticeSchema.parse(JSON.parse(await readFile(path, "utf8")));
        const key = noticeKey(notice);
        const receipt = join(this.delivered, `${key}.json`);
        const hasReceipt = await readFile(receipt).then(
          () => true,
          (error: unknown) => {
            if (isMissing(error)) return false;
            throw error;
          },
        );
        if (!hasReceipt) {
          if (signal.aborted) return;
          const result = await this.notifications.send({
            title: notice.title,
            body: notice.body,
            key,
            open: { type: "screen", screenId: "resources" },
          });
          if (result.status === "rate_limited") return;
          await writeJson(receipt, { deliveredAt: new Date().toISOString() });
        }
        // Keep an event if its producer replaced the file while we were sending.
        const current = noticeSchema.parse(JSON.parse(await readFile(path, "utf8")));
        if (noticeKey(current) === key) await unlink(path);
      } catch (error) {
        if (!isMissing(error)) console.warn(`Dashboard notice ${id} could not be processed`, error);
      }
    }
  }
}
