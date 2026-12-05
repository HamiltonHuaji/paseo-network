import { useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useHosts, useSettings, type PluginScreenProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsInput,
} from "@getpaseo/plugin/client/ui";
import { ownerOf, preferences, type Permit } from "../shared/network";
import type { Bridge } from "./bridge";

function useNetworkHosts(bridge: Bridge) {
  const hosts = useHosts();
  useEffect(
    () => bridge.hosts(hosts.filter((h) => h.status === "online").map((h) => h.serverId)),
    [bridge, hosts],
  );
  return hosts;
}
export function HostDiscovery({ bridge }: { bridge: Bridge }) {
  useNetworkHosts(bridge);
  return null;
}
export function MultiHostScreen(props: PluginScreenProps & { bridge: Bridge }) {
  const hosts = useNetworkHosts(props.bridge);
  return <NetworkScreen {...props} hosts={hosts} />;
}
export function NetworkScreen({
  theme,
  bridge,
  host,
  hosts,
}: PluginScreenProps & {
  bridge: Bridge;
  hosts?: readonly { serverId: string; label: string }[];
}) {
  const [state, setState] = useState(bridge.read);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  useEffect(() => {
    const update = () => setState(bridge.read());
    const stop = bridge.subscribe(update);
    update();
    return stop;
  }, [bridge]);
  const label = (id: string) =>
    hosts?.find((h) => h.serverId === id)?.label ?? (host.id === id ? host.label : id);
  const identity = (id: string) => (label(id) === id ? id : label(id) + " (" + id + ")");
  async function answer(permit: Permit, source: string, allow: boolean) {
    try {
      if (!(await bridge.answer(permit, source, allow))) throw new Error("请求已处理或过期");
      setError("");
      await bridge.refresh();
    } catch (e) {
      setError(String(e));
    }
  }
  const color = theme.colors.foreground;
  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }}>
      {!bridge.canTarget && (
        <Text style={{ color: theme.colors.foregroundMuted }}>
          当前客户端仅显示所选主机。跨主机中转需要支持指定目标的客户端。
        </Text>
      )}
      <SettingsInput label="筛选标签或对象" onChangeText={setFilter} />
      {Boolean(error || state.error) && (
        <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>
          {error || state.error}
        </Text>
      )}
      {state.hosts.map((host) => (
        <SettingsSection key={host.self} title={label(host.self)}>
          <Text selectable style={{ color }}>
            {host.self}
            {host.tags.length ? " · " + host.tags.join(" · ") : ""}
          </Text>
          {host.approvals.map((p) => (
            <SettingsCard key={p.id + p.version}>
              <SettingsRow label="凭证传输请求" hint={p.version}>
                <Text selectable style={{ color }}>
                  {p.handle} → {identity(p.destination)}
                </Text>
              </SettingsRow>
              <SettingsAction
                label="允许发送此版本"
                actionLabel="批准本次"
                onPress={() => void answer(p, host.self, true)}
              />
              <SettingsAction
                label="拒绝本次传输"
                actionLabel="拒绝"
                onPress={() => void answer(p, host.self, false)}
              />
            </SettingsCard>
          ))}
          {host.objects
            .filter(
              (m) =>
                !m.deleted &&
                [m.handle, ...host.tags, ...m.tags].some((x) =>
                  x.toLowerCase().includes(filter.toLowerCase()),
                ),
            )
            .map((m) => (
              <View key={m.handle}>
                <Text selectable style={{ color }}>
                  {m.handle}
                </Text>
                <Text selectable style={{ color: theme.colors.foregroundMuted }}>
                  {[
                    m.credential ? "凭证" : null,
                    ownerOf(m.handle) && ownerOf(m.handle) !== host.self ? "缓存" : null,
                    ...m.tags,
                    m.size + " B",
                    m.version,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              </View>
            ))}
        </SettingsSection>
      ))}
    </ScrollView>
  );
}
const split = (text: string) => [
  ...new Set(
    text
      .split(/[,，\n]/)
      .map((x) => x.trim())
      .filter(Boolean),
  ),
];
export function HostSettings() {
  const settings = useSettings(preferences);
  if (settings.status !== "ready")
    return (
      <SettingsSection title="Paseo Network">
        <SettingsAction
          label={settings.status === "loading" ? "读取设置中" : settings.error}
          actionLabel="刷新"
          onPress={settings.reload}
        />
      </SettingsSection>
    );
  return (
    <Editor
      key={settings.revision}
      initial={settings.values}
      error={settings.saveError}
      saving={settings.saving}
      save={(values) => settings.save(values, settings.revision)}
    />
  );
}
function Editor({
  initial,
  error,
  saving,
  save,
}: {
  initial: { tags: string[]; autoApproveFor: string[] };
  error: string | null;
  saving: boolean;
  save: (v: { tags: string[]; autoApproveFor: string[] }) => Promise<boolean>;
}) {
  const [tags, setTags] = useState(initial.tags.join(", "));
  const [peers, setPeers] = useState(initial.autoApproveFor.join(", "));
  return (
    <SettingsSection title="Paseo Network">
      <SettingsCard>
        <SettingsInput
          label="主机标签"
          hint="多个标签用逗号分隔"
          initialValue={tags}
          onChangeText={setTags}
        />
        <SettingsInput
          label="凭证免确认的目标主机 ID"
          hint="多个 ID 用逗号分隔。留空时每次传输都需要批准。"
          initialValue={peers}
          onChangeText={setPeers}
          error={error}
        />
        <SettingsAction
          label="主机设置"
          actionLabel="保存"
          disabled={saving}
          onPress={() => void save({ tags: split(tags), autoApproveFor: split(peers) })}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
