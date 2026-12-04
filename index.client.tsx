import * as sdk from "@getpaseo/plugin/client";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { startBridge } from "./client/bridge";
import { HostSettings, NetworkScreen, useNetworkHosts } from "./client/screens";

export default function contribute(client: PluginClientContext) {
  if (!("supportsPluginRpcTargets" in sdk) || sdk.supportsPluginRpcTargets !== true)
    throw new Error(
      "Paseo Network requires the host-targeted RPC support in Paseo fork 0.18.1005 or later.",
    );
  const bridge = startBridge(client);
  client.addSidebarHeaderItem({
    id: "network",
    title: "Paseo Network",
    Component: function NetworkItem({ openScreen, currentScreen }) {
      useNetworkHosts(bridge);
      return (
        <SidebarRow
          icon="Network"
          active={currentScreen?.screenId === "network"}
          onPress={() => openScreen({ screenId: "network" })}
        />
      );
    },
  });
  client.addScreen({
    id: "network",
    title: "Paseo Network",
    Component: (props) => <NetworkScreen {...props} bridge={bridge} client={client} />,
  });
  client.addSettingsScreen({
    id: "host",
    title: "Paseo Network",
    icon: "Network",
    Component: HostSettings,
  });
  return () => bridge.close();
}
