import { useQuery } from "@tanstack/react-query";
import { copyText, useToast } from "@getpaseo/plugin/client/ui";
import { createContext, useCallback, useContext, type ReactNode } from "react";
import { View } from "react-native";
import { useLabels } from "./labels";
import { Button, Field, rail, type Colors } from "./ui";

interface DesktopPaths {
  invoke(command: "desktop_daemon_status"): Promise<unknown>;
  dialog: {
    open(options: {
      directory: boolean;
      defaultPath?: string;
      createDirectory?: boolean;
    }): Promise<unknown>;
  };
  editor: {
    listTargets(input?: {
      workspacePath?: string;
    }): Promise<readonly { id: string; kind: string }[]>;
    openTarget(input: {
      editorId: string;
      workspacePath: string;
      filePath?: string;
    }): Promise<void>;
  };
}

function hostBridge(): DesktopPaths | null {
  const value = Reflect.get(globalThis, "paseoDesktop") as Partial<DesktopPaths> | undefined;
  if (typeof value?.invoke !== "function" || typeof value.dialog?.open !== "function") return null;
  if (
    typeof value.editor?.listTargets !== "function" ||
    typeof value.editor?.openTarget !== "function"
  )
    return null;
  return value as DesktopPaths;
}

const context = createContext<DesktopPaths | null>(null);

export function PathProvider({ hostId, children }: { hostId: string; children: ReactNode }) {
  const bridge = hostBridge();
  const status = useQuery({
    queryKey: ["eda-toolbox", "local-desktop-host"],
    enabled: bridge !== null,
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const result = await bridge?.invoke("desktop_daemon_status");
      return result && typeof result === "object" && "serverId" in result ? result.serverId : null;
    },
  });
  return (
    <context.Provider value={status.data === hostId ? bridge : null}>{children}</context.Provider>
  );
}

function isAbsolute(value: string) {
  return /^(?:[/\\]{2}|\/|[A-Za-z]:[/\\])/u.test(value);
}

export function fullPath(value: string, base = "") {
  const trimmed = value.trim();
  if (!trimmed || isAbsolute(trimmed)) return trimmed;
  if (!isAbsolute(base)) return "";
  const slash = base.includes("\\") && !base.includes("/") ? "\\" : "/";
  return base.replace(/[/\\]+$/u, "") + slash + trimmed;
}

function relativeTo(base: string, input: string) {
  const prefix = base.replaceAll("\\", "/").replace(/\/$/u, "") + "/";
  const path = input.replaceAll("\\", "/");
  const compare = (value: string) =>
    /^[A-Za-z]:|^\/\//u.test(prefix) ? value.toLowerCase() : value;
  if (!compare(path).startsWith(compare(prefix))) return "";
  return path.slice(prefix.length);
}

interface PathProps {
  colors: Colors;
  compact: boolean;
  value: string;
  base?: string;
  directory?: boolean;
  relative?: boolean;
  label?: string;
}

function usePathActions(
  { value, base = "", directory = true, relative, label }: PathProps,
  change?: (value: string) => void,
) {
  const bridge = useContext(context);
  const toast = useToast();
  const tr = useLabels();
  const path = fullPath(value, base);
  const report = useCallback(
    (error: unknown) => toast.error(error instanceof Error ? error.message : String(error)),
    [toast],
  );
  const browse = useCallback(() => {
    if (!bridge || !change) return;
    const open = bridge.dialog.open;
    const select = async () => {
      const picked = await open({
        directory,
        createDirectory: directory,
        defaultPath: path || base || undefined,
      });
      if (typeof picked !== "string" || !isAbsolute(picked)) return;
      const next = relative ? relativeTo(base, picked) : picked;
      if (!next) throw new Error(tr("Choose a file inside the current directory."));
      change(next);
    };
    void select().catch(report);
  }, [bridge, change, path, base, directory, relative, tr, report]);
  const reveal = useCallback(() => {
    if (!bridge || !path) return;
    const workspacePath = directory ? path : path.replace(/[^/\\]+$/u, "") || base;
    const { editor } = bridge;
    const open = async () => {
      const targets = await editor.listTargets({ workspacePath });
      const target = targets.find(({ kind }) => kind === "file-manager");
      if (!target) throw new Error(tr("File manager is unavailable."));
      await editor.openTarget({
        editorId: target.id,
        workspacePath,
        ...(directory ? {} : { filePath: path }),
      });
    };
    void open().catch(report);
  }, [bridge, path, base, directory, tr, report]);
  const copy = useCallback(
    () => void copyText(path || value.trim()).catch(report),
    [path, value, report],
  );
  return { bridge, path, browse, reveal, copy, tr, label };
}

export function PathActions(props: PathProps & { change?: (value: string) => void }) {
  const { colors, compact, value, change, label } = props;
  const { bridge, path, browse, reveal, copy, tr } = usePathActions(props, change);
  if (!bridge && !value.trim()) return null;
  return (
    <View style={rail}>
      {bridge && change && (
        <Button
          colors={colors}
          compact={compact}
          icon="FolderSearch"
          label={tr("Browse")}
          accessibleLabel={label ? tr("Browse") + " · " + label : undefined}
          onPress={browse}
        />
      )}
      {bridge && path && (
        <Button
          colors={colors}
          compact={compact}
          icon="FolderOpen"
          label={tr("Open in file manager")}
          accessibleLabel={label ? tr("Open in file manager") + " · " + label : undefined}
          onPress={reveal}
        />
      )}
      {!bridge && (
        <Button
          colors={colors}
          compact={compact}
          icon="Copy"
          label={tr("Copy path")}
          onPress={copy}
        />
      )}
    </View>
  );
}

export function PathField({
  label,
  change,
  alignCaption,
  ...props
}: PathProps & { label: string; change(value: string): void; alignCaption?: boolean }) {
  return (
    <View style={pathFieldStyle}>
      <Field
        colors={props.colors}
        compact={props.compact}
        alignCaption={alignCaption}
        label={label}
        value={props.value}
        onChange={change}
      />
      <PathActions label={label} change={change} {...props} />
    </View>
  );
}

const pathFieldStyle = { gap: 5 } as const;

export async function downloadText(name: string, content: string) {
  const document = globalThis.document;
  if (!document) return copyText(content);
  const href = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = name.split(/[/\\]/u).at(-1) || "eda-script.txt";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1_000);
}
