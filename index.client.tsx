import * as sdk from "@getpaseo/plugin/client";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { startBridge } from "./client/bridge";
import { HostSettings, HostDiscovery, MultiHostScreen, NetworkScreen } from "./client/screens";

export default function contribute(client: PluginClientContext) {
  const canTarget = "supportsPluginRpcTargets" in sdk && sdk.supportsPluginRpcTargets === true;
  const bridge = startBridge(client, canTarget);
  const Screen = canTarget ? MultiHostScreen : NetworkScreen;
  client.addSidebarHeaderItem({
    id: "network",
    title: "Paseo Network",
    Component: function NetworkItem({ openScreen, currentScreen }) {
      return (
        <>
          {canTarget && <HostDiscovery bridge={bridge} />}
          <SidebarRow
            icon="Network"
            active={currentScreen?.screenId === "network"}
            onPress={() => openScreen({ screenId: "network" })}
          />
        </>
      );
    },
  });
  client.addScreen({
    id: "network",
    title: "Paseo Network",
    Component: (props) => <Screen {...props} bridge={bridge} />,
  });
  client.addSettingsScreen({
    id: "host",
    title: "Paseo Network",
    icon: "Network",
    Component: HostSettings,
  });
  return () => bridge.close();
}
