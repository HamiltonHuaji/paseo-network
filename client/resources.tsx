import * as sdk from "@getpaseo/plugin/client";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { watchDashboard, type DashboardEvent, type DashboardState } from "../shared/contracts";
import { SourceCard } from "./source-card";

type Screen = sdk.PluginScreenProps;
type Host = sdk.PluginHostSummary;

function applyEvent(previous: DashboardState | undefined, event: DashboardEvent): DashboardState {
  if (event.type === "snapshot") return { sources: event.sources, problems: event.problems };
  const sources = new Map(previous?.sources.map((source) => [source.id, source]));
  for (const id of event.remove) sources.delete(id);
  for (const source of event.upsert) sources.set(source.id, source);
  return {
    sources: [...sources.values()].sort((a, b) => a.id.localeCompare(b.id)),
    problems: event.problems,
  };
}

function hostKey(serverId: string) {
  return ["paseo-dashboard", serverId];
}

function HostHeader({
  host,
  colors,
  children,
}: {
  host: Host;
  colors: Screen["theme"]["colors"];
  children?: React.ReactNode;
}) {
  return (
    <View style={styles.heading}>
      <Text style={[styles.hostTitle, { color: colors.foreground }]}>{host.label}</Text>
      {children}
    </View>
  );
}

function SourceList({
  sources,
  problems,
  now,
  theme,
  layout,
}: Pick<Screen, "theme" | "layout"> & DashboardState & { now: number }) {
  const colors = theme.colors;
  return (
    <>
      {problems.map(({ id, message }) => (
        <Text key={id} accessibilityRole="alert" style={{ color: colors.statusDanger }}>
          {id} · {message}
        </Text>
      ))}
      {sources.map((source) => (
        <SourceCard key={source.id} source={source} now={now} theme={theme} layout={layout} />
      ))}
    </>
  );
}

function OnlineHost({
  host,
  target,
  theme,
  layout,
  now,
}: Pick<Screen, "theme" | "layout"> & {
  host: Host;
  target: string | undefined;
  now: number;
}) {
  const colors = theme.colors;
  const queryClient = useQueryClient();
  const queryKey = hostKey(host.serverId);
  const { data } = useQuery<DashboardState>({
    queryKey,
    queryFn: skipToken,
  });
  const [subscriptionRevision, restart] = useState(0);
  const subscription = sdk.useSubscription(
    watchDashboard,
    { revision: subscriptionRevision },
    (event) =>
      queryClient.setQueryData<DashboardState>(queryKey, (previous) => applyEvent(previous, event)),
    { serverId: target },
  );
  const failure = subscription.status === "error" ? subscription.error : null;

  return (
    <View style={styles.host}>
      <HostHeader host={host} colors={colors}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Refresh ${host.label}`}
          disabled={subscription.status === "connecting"}
          style={[styles.refresh, { backgroundColor: colors.surface2 }]}
          onPress={() => restart((revision) => revision + 1)}
        >
          <Text style={{ color: colors.foreground }}>Refresh</Text>
        </Pressable>
      </HostHeader>
      {failure && (
        <Text accessibilityRole="alert" style={{ color: colors.statusDanger }}>
          {failure.message}
        </Text>
      )}
      {subscription.status === "connecting" && !data && (
        <Text style={{ color: colors.foregroundMuted }}>Connecting to Dashboard…</Text>
      )}
      {data && <SourceList {...data} now={now} theme={theme} layout={layout} />}
      {data?.sources.length === 0 && data.problems.length === 0 && (
        <Text style={{ color: colors.foregroundMuted }}>No resource sources on this host yet.</Text>
      )}
    </View>
  );
}

function OfflineHost({
  host,
  theme,
  layout,
  now,
}: Pick<Screen, "theme" | "layout"> & {
  host: Host;
  now: number;
}) {
  const colors = theme.colors;
  const { data } = useQuery<DashboardState>({
    queryKey: hostKey(host.serverId),
    queryFn: skipToken,
  });
  return (
    <View style={styles.host}>
      <HostHeader host={host} colors={colors}>
        <Text style={{ color: colors.foregroundMuted }}>{host.status}</Text>
      </HostHeader>
      {data && <SourceList {...data} now={now} theme={theme} layout={layout} />}
    </View>
  );
}

export function Resources({ host, theme, layout }: Screen) {
  const hosts = sdk.useHosts();
  const canTarget = sdk.supportsPluginRpcTargets === true;
  const current = hosts.find(({ serverId }) => serverId === host.id);
  const targets: readonly Host[] = canTarget
    ? hosts
    : [current ?? { serverId: host.id, label: host.label, status: "online" }];
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={[styles.scroll, { padding: layout.compact ? 14 : 24 }]}
    >
      <View style={styles.content}>
        {targets.map((candidate) =>
          candidate.status === "online" ? (
            <OnlineHost
              key={candidate.serverId}
              host={candidate}
              target={canTarget ? candidate.serverId : undefined}
              theme={theme}
              layout={layout}
              now={now}
            />
          ) : (
            <OfflineHost
              key={candidate.serverId}
              host={candidate}
              theme={theme}
              layout={layout}
              now={now}
            />
          ),
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { alignItems: "center" },
  content: { width: "100%", maxWidth: 1100, gap: 24 },
  host: { gap: 10 },
  heading: {
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  hostTitle: { flexShrink: 1, fontSize: 18, fontWeight: "600" },
  refresh: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 7 },
});
