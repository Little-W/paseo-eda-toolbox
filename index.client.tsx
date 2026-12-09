import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useCallback } from "react";
import { message } from "./client/labels";
import { Toolbox, ToolboxScreen } from "./client/toolbox";
import { ToolboxSettings } from "./client/settings";

const screenId = "toolbox";

function routedWorkspace(hostId: string) {
  const route = /^\/h\/([^/]+)\/workspace\/([^/]+)\/?$/.exec(globalThis.location?.pathname ?? "");
  if (!route) return undefined;
  try {
    return decodeURIComponent(route[1]!) === hostId ? decodeURIComponent(route[2]!) : undefined;
  } catch {
    return undefined;
  }
}

function ToolboxSidebar({ currentScreen, host, layout, openScreen }: PluginSidebarItemProps) {
  const active = currentScreen?.screenId === screenId;
  const open = useCallback(() => {
    if (active) return;
    const workspaceId = layout.platform === "web" ? routedWorkspace(host.id) : undefined;
    openScreen({ screenId, ...(workspaceId ? { params: { workspaceId } } : {}) });
  }, [active, host.id, layout.platform, openScreen]);
  return <SidebarRow icon="Cpu" active={active} onPress={open} />;
}

export default function contribute(client: PluginClientContext) {
  const title = message("EDA Toolbox");
  const removePanel = client.addWorkspacePanel({
    id: screenId,
    title,
    icon: "Cpu",
    Component: Toolbox,
  });
  const removeScreen = client.addScreen({ id: screenId, title, Component: ToolboxScreen });
  const removeSidebar = client.addSidebarHeaderItem({
    id: screenId,
    title,
    Component: ToolboxSidebar,
  });
  const removeSettings = client.addSettingsScreen({
    id: screenId,
    title,
    icon: "Cpu",
    Component: ToolboxSettings,
  });
  const removeCommand = client.addCommandCenterItem({
    id: "open-toolbox",
    title: message("Open EDA Toolbox"),
    icon: "Cpu",
    context: "workspace",
    onSelect({ workspaceLayout }) {
      workspaceLayout.open({ panelId: screenId });
    },
  });
  return () => {
    removeCommand();
    removeSettings();
    removeSidebar();
    removeScreen();
    removePanel();
  };
}
