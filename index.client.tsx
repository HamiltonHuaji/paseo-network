import {
  useSettings,
  type PluginClientContext,
  type PluginSidebarItemProps,
  type PluginSurfaceProps,
} from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
  SidebarRow,
} from "@getpaseo/plugin/client/ui";
import { Text } from "react-native";
import { Resources } from "./client/resources";
import { preferences } from "./shared/contracts";

function ResourceSidebar({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="LayoutDashboard"
      active={currentScreen?.screenId === "resources"}
      onPress={() => openScreen({ screenId: "resources" })}
    />
  );
}

function ResourceSettings({ theme }: PluginSurfaceProps) {
  const settings = useSettings(preferences);
  if (settings.status === "loading") {
    return <Text style={{ color: theme.colors.foreground }}>Loading settings…</Text>;
  }
  if (settings.status !== "ready") {
    return (
      <SettingsSection title="Resource Dashboard">
        <Text style={{ color: theme.colors.statusDanger }}>{settings.error}</Text>
        <SettingsAction label="Settings" actionLabel="Reload" onPress={settings.reload} />
      </SettingsSection>
    );
  }
  return (
    <SettingsSection title="Resource Dashboard">
      <SettingsCard>
        <SettingsSwitch
          label="Send resource notifications"
          value={settings.values.notifications}
          disabled={settings.saving}
          onValueChange={(notifications) =>
            void settings.save({ notifications }, settings.revision)
          }
        />
      </SettingsCard>
      {settings.saveError && (
        <Text style={{ color: theme.colors.statusDanger }}>{settings.saveError}</Text>
      )}
    </SettingsSection>
  );
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: "resources", title: "Resource Dashboard", Component: Resources });
  client.addSidebarHeaderItem({
    id: "resources",
    title: "Resource Dashboard",
    Component: ResourceSidebar,
  });
  client.addSettingsScreen({
    id: "notifications",
    title: "Notifications",
    icon: "Bell",
    Component: ResourceSettings,
  });
  return () => {};
}
