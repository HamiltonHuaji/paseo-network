import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import {
  noticeSchema,
  preferences,
  publishSchema,
  readDashboard,
  watchDashboard,
} from "./shared/contracts";
import { Dashboard } from "./server/dashboard";
import { SourceFiles } from "./server/files";
import { NoticeQueue } from "./server/notices";

export default function contribute(server: PluginServerContext) {
  const paseoHome = process.env.PASEO_HOME?.trim() || join(homedir(), ".paseo");
  const directory = resolve(paseoHome, "plugin-data", "paseo-dashboard");
  const sources = new SourceFiles(join(directory, "sources"));
  const notices = new NoticeQueue(directory, server.notifications);
  const dashboard = new Dashboard(sources, notices);
  const settings = server.registerSettings(preferences);
  let settingsChanged = false;
  const stopSettings = settings.subscribe((state) => {
    settingsChanged = true;
    dashboard.enableNotifications(state.status === "ready" && state.values.notifications);
  });
  void settings
    .read()
    .then((state) => {
      if (!settingsChanged && state.status === "ready")
        dashboard.enableNotifications(state.values.notifications);
    })
    .catch((error: unknown) => console.warn("Dashboard settings could not be loaded", error));

  server.handle(readDashboard, () => dashboard.read());
  server.handle(watchDashboard, async (_input, { push, signal }) => {
    for await (const event of dashboard.events(signal)) await push(event);
  });

  const tools = [
    defineAgentTool({
      name: "dashboard_sources",
      description:
        "List local Resource Dashboard sources and find the directories where a collector can publish snapshots and notices.",
      input: z.object({}),
      async execute() {
        const state = await dashboard.read();
        const data = {
          snapshotsDirectory: sources.directory,
          noticesDirectory: notices.pending,
          sources: state.sources.map(({ id, title, observedAt }) => ({ id, title, observedAt })),
          problems: state.problems,
        };
        return { text: JSON.stringify(data, null, 2), structuredContent: data };
      },
    }),
    defineAgentTool({
      name: "dashboard_publish",
      description:
        "Publish a complete replacement snapshot for one source on this daemon. Pick a stable source ID that belongs to your integration. Use metrics for summary values and tables for records.",
      input: publishSchema,
      async execute(input) {
        const observedAt = input.observedAt ?? new Date().toISOString();
        await dashboard.publish({ ...input, observedAt });
        return { text: `Published dashboard source ${input.id}.` };
      },
    }),
    defineAgentTool({
      name: "dashboard_notice",
      description:
        "Queue a Resource Dashboard notice on this daemon. Use the same source ID and event ID for retries. Delivery follows the host's notification setting.",
      input: noticeSchema,
      async execute(notice) {
        await notices.enqueue(notice);
        return { text: `Queued dashboard notice ${notice.sourceId}/${notice.id}.` };
      },
    }),
  ];
  const unhook = server.addHook("agent.open.before", async ({ request }) => ({
    ...request,
    tools: [...request.tools, ...tools],
  }));
  return () => {
    unhook();
    stopSettings();
    dashboard.close();
  };
}
