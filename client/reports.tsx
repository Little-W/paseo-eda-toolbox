import type { RpcOutput } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import {
  FlatList,
  HtmlFrame,
  Icon,
  Loading,
  type HtmlFrameHandle,
} from "@getpaseo/plugin/client/ui";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type ListRenderItemInfo,
  type PressableStateCallbackType,
} from "react-native";
import {
  edaReportEditor,
  edaReportList,
  edaReportRead,
  reportKinds,
  type ReportFile,
} from "../shared/reports";
import { ContextPicker } from "./context-picker";
import type { SharedProps } from "./model";
import { Button, Copy, Field, Notice, rail, type Colors } from "./ui";

const categoryLabels = {
  timing: "Timing reports",
  synthesis: "Synthesis reports",
  dft: "DFT reports",
  physical: "Physical design reports",
  simulation: "Simulation reports",
  summary: "Summary reports",
  other: "Other reports",
} as const;

const editorWords = {
  title: "EDA report preview",
  filter: "Filter report markers",
  overview: "Report marker distribution. Click a mark to jump to its line.",
  markers: "Report markers",
  all: "All report markers",
  previous: "Previous marker",
  next: "Next marker",
  find: "Find in report",
  line: "Report line",
  goToLine: "Go to report line",
  go: "Go to line",
  error: "Report errors",
  warning: "Report warnings",
  timing: "Timing fields",
  drc: "DRC fields",
  coverage: "Coverage fields",
  area: "Area and power fields",
  success: "Successful checks",
} as const;

const frameTranslations: Record<string, string> = {
  "Report markers": "Markers",
  "All report markers": "All",
  "Report errors": "Errors",
  "Report warnings": "Warnings",
  "Report line": "Line",
  "Go to report line": "Go to line",
  "Go to line": "Go",
  "Find in report": "Find",
  "Timing fields": "Timing",
  "DRC fields": "DRC",
  "Coverage fields": "Coverage and scan",
  "Area and power fields": "Area and power",
};

export interface ReportTarget {
  path: string;
  line?: number;
}
type Strings = Pick<SharedProps, "tr" | "colors">;
type Catalog = UseQueryResult<RpcOutput<typeof edaReportList>>;
type Preview = UseQueryResult<RpcOutput<typeof edaReportRead>>;
type EditorAsset = UseQueryResult<RpcOutput<typeof edaReportEditor>>;
const supportsPreview = typeof HtmlFrame !== "undefined";
type OnSelect = (target?: ReportTarget) => void;
type OpenSource = (path: string, line?: number) => void;
const styles = StyleSheet.create({
  surface: { flex: 1, minHeight: 0, flexDirection: "row" },
  panel: { flex: 1, minHeight: 0, minWidth: 0 },
  hidden: { display: "none" },
  catalog: { gap: 8, padding: 12, minHeight: 0 },
  toolbar: { ...rail, justifyContent: "space-between", alignItems: "center" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    padding: 9,
    marginHorizontal: 2,
    marginBottom: 4,
    minHeight: 59,
    borderRadius: 7,
    borderWidth: 1,
  },
  rowCopy: { flex: 1, minWidth: 0, gap: 2 },
  heading: {
    ...rail,
    minHeight: 58,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
  },
  headingCopy: { flex: 1, minWidth: 120, gap: 3 },
  status: { padding: 12, minHeight: 60 },
});
function useColors(colors: Colors) {
  return useMemo(
    () =>
      StyleSheet.create({
        surface: { ...styles.surface, backgroundColor: colors.surface0 },
        wideCatalog: {
          ...styles.catalog,
          width: 295,
          borderRightWidth: 1,
          borderRightColor: colors.border,
        },
        compactCatalog: { ...styles.catalog, flex: 1 },
        title: { color: colors.foreground, fontSize: 16, fontWeight: "700" },
        name: { color: colors.foreground, fontSize: 13, fontWeight: "600" },
        detail: { color: colors.foregroundMuted, fontSize: 11 },
        heading: { ...styles.heading, borderBottomColor: colors.border },
        headingTitle: { color: colors.foreground, fontSize: 14, fontWeight: "700" },
      }),
    [colors],
  );
}
type ReportStyles = ReturnType<typeof useColors>;
const reportKey = ({ path }: ReportFile) => path;

function shortSize(bytes: number) {
  if (bytes < 1024) return bytes.toLocaleString() + " B";
  const format = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 1 });
  return bytes < 1024 ** 2 ? format(bytes / 1024) + " KiB" : format(bytes / 1024 ** 2) + " MiB";
}

function isDark(color: string) {
  const match = /^#([a-f0-9]{6})/i.exec(color);
  const rgb = match
    ? match[1]?.match(/../g)?.map((value) => parseInt(value, 16))
    : /^rgba?\(([^)]+)\)/
        .exec(color)?.[1]
        ?.split(/[,\s]+/)
        .map(Number);
  return !!rgb && 0.2126 * (rgb[0] ?? 0) + 0.7152 * (rgb[1] ?? 0) + 0.0722 * (rgb[2] ?? 0) < 128;
}

function MonacoFrame({
  html,
  document,
  line,
  onLine,
  colors,
  tr,
}: Strings & { html: string; document?: string; line: number; onLine(line: number): void }) {
  const bridge = useRef<HtmlFrameHandle>(null);
  const serial = useRef(0);
  const [ready, setReady] = useState(false);
  const [rendered, setRendered] = useState(0);
  const [failed, setFailed] = useState(false);
  const dark = isDark(colors.surface0);
  const labels = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(editorWords).map(([key, name]) => {
          const translated = tr(name);
          return [key, translated === name ? (frameTranslations[name] ?? name) : translated];
        }),
      ),
    [tr],
  );
  useEffect(() => {
    if (ready) bridge.current?.postMessage({ type: "report-init", dark, labels });
  }, [ready, dark, labels]);
  useEffect(() => {
    if (!ready || document === undefined || !bridge.current) return;
    const id = ++serial.current;
    const send = bridge.current.postMessage.bind(bridge.current);
    send({ type: "report-start", id, line });
    const chunkLength = 256 * 1024;
    for (let offset = 0; offset < document.length; offset += chunkLength) {
      send({
        type: "report-chunk",
        id,
        text: document.slice(offset, offset + chunkLength),
      });
    }
    send({ type: "report-end", id });
  }, [document, line, ready]);
  const receive = useCallback(
    (message: unknown) => {
      if (!message || typeof message !== "object") return;
      if ("type" in message && message.type === "report-editor-ready") setReady(true);
      if (
        "type" in message &&
        message.type === "report-rendered" &&
        "id" in message &&
        message.id === serial.current
      )
        setRendered(serial.current);
      if (
        "type" in message &&
        message.type === "report-line" &&
        "line" in message &&
        typeof message.line === "number" &&
        Number.isSafeInteger(message.line) &&
        message.line > 0
      ) {
        onLine(message.line);
      }
    },
    [onLine],
  );
  const fail = useCallback(() => setFailed(true), []);
  if (failed)
    return (
      <Notice colors={colors} error>
        {tr("Report preview failed to load.")}
      </Notice>
    );
  return (
    <View style={styles.panel}>
      <HtmlFrame
        ref={bridge}
        html={html}
        fill
        testID="eda-monaco-report"
        onMessage={receive}
        onError={fail}
      />
      {document !== undefined && rendered === 0 && <Loading />}
    </View>
  );
}

function ReportRow({
  colors,
  report,
  selected,
  select,
  tr,
  appearance,
}: Strings & {
  report: ReportFile;
  selected: boolean;
  select: OnSelect;
  appearance: ReportStyles;
}) {
  const open = useCallback(() => select({ path: report.path }), [report.path, select]);
  const accessibilityState = useMemo(() => ({ selected }), [selected]);
  const rowStyle = useCallback(
    (state: PressableStateCallbackType) => {
      let backgroundColor = colors.surface0;
      if (state.pressed || ("hovered" in state && state.hovered)) backgroundColor = colors.surface1;
      if (selected) backgroundColor = colors.surface2;
      return {
        ...styles.row,
        backgroundColor,
        borderColor: selected ? colors.accent : colors.border,
      };
    },
    [colors, selected],
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={report.path}
      accessibilityState={accessibilityState}
      onPress={open}
      testID="eda-report-row"
      style={rowStyle}
    >
      <Icon name="FileText" size={16} color={selected ? colors.accent : colors.foregroundMuted} />
      <View style={styles.rowCopy}>
        <Text numberOfLines={1} style={appearance.name}>
          {report.name}
        </Text>
        <Text numberOfLines={1} ellipsizeMode="middle" style={appearance.detail}>
          {report.path}
        </Text>
        <Text numberOfLines={1} style={appearance.detail}>
          {tr(categoryLabels[report.kind])} · {shortSize(report.size)}
        </Text>
      </View>
    </Pressable>
  );
}

function CatalogPane({
  colors,
  tr,
  compact,
  appearance,
  catalog,
  selection,
  select,
  refresh,
  visible,
}: Strings & {
  compact: boolean;
  appearance: ReportStyles;
  catalog: Catalog;
  selection?: string;
  select: OnSelect;
  refresh(): void;
  visible: boolean;
}) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const options = useMemo(
    () => [
      { value: "", label: tr("All report categories") },
      ...reportKinds.map((kind) => ({ value: kind, label: tr(categoryLabels[kind]) })),
    ],
    [tr],
  );
  const files = useMemo(() => {
    const words = search.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    return (catalog.data?.reports ?? []).filter(
      (report) =>
        (!category || category === report.kind) &&
        words.every((word) => report.path.toLocaleLowerCase().includes(word)),
    );
  }, [catalog.data, category, search]);
  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<ReportFile>) => (
      <ReportRow
        colors={colors}
        report={item}
        tr={tr}
        appearance={appearance}
        selected={selection === item.path}
        select={select}
      />
    ),
    [colors, tr, appearance, selection, select],
  );
  const empty = catalog.isError ? null : (
    <Copy colors={colors} quiet>
      {tr(
        catalog.data?.reports.length
          ? "No reports match these filters."
          : "No reports found in this workspace.",
      )}
    </Copy>
  );
  const pane = compact ? appearance.compactCatalog : appearance.wideCatalog;
  const loading = (
    <View style={styles.status}>
      <Loading />
    </View>
  );
  return (
    <View style={visible ? pane : styles.hidden}>
      <View style={styles.toolbar}>
        <Text accessibilityRole="header" style={appearance.title}>
          {tr("Workspace reports")}
        </Text>
        <Button
          colors={colors}
          compact={compact}
          icon="RefreshCw"
          label={tr("Refresh")}
          accessibleLabel={tr("Refresh reports")}
          disabled={catalog.isFetching}
          onPress={refresh}
        />
      </View>
      <Field
        colors={colors}
        label={tr("Search reports")}
        value={search}
        onChange={setSearch}
        placeholder={tr("Search by name or path")}
        compact={compact}
      />
      <ContextPicker
        colors={colors}
        compact={compact}
        options={options}
        value={category}
        onChange={setCategory}
        label={tr("Report category")}
        formControl
        testID="eda-report-category"
      />
      {catalog.isError && (
        <Notice colors={colors} error>
          {catalog.error.message}
        </Notice>
      )}
      {catalog.data?.limited && (
        <Copy colors={colors} quiet>
          {tr("Some reports could not be listed.")}
        </Copy>
      )}
      {catalog.data && (
        <Copy colors={colors} quiet>
          {files.length.toLocaleString()} / {catalog.data.reports.length.toLocaleString()}
        </Copy>
      )}
      {catalog.isPending && loading}
      {!catalog.isPending && files.length === 0 && empty}
      {!catalog.isPending && files.length > 0 && (
        <FlatList data={files} keyExtractor={reportKey} renderItem={renderItem} />
      )}
    </View>
  );
}

function describePreview(
  target: ReportTarget | undefined,
  preview: Preview,
  html: EditorAsset,
  tr: Strings["tr"],
) {
  if (!target) return tr("Select a report to preview it.");
  if (preview.isError) return preview.error.message;
  if (preview.data?.status === "too-large")
    return tr("This file is too large for inline preview (limit 3 MiB).");
  if (preview.data?.status === "not-text") return tr("This report is not UTF-8 text.");
  if (!supportsPreview && preview.data?.status === "ready")
    return tr("Update Paseo to use the report preview.");
  if (html.isError && preview.data?.status === "ready") return tr("Report preview failed to load.");
  return "";
}

function PreviewHeading({
  colors,
  tr,
  compact,
  appearance,
  title,
  file,
  back,
  showSource,
}: Strings & {
  compact: boolean;
  appearance: ReportStyles;
  title: string;
  file?: ReportFile;
  back(): void;
  showSource(): void;
}) {
  return (
    <View style={appearance.heading}>
      {compact && (
        <Button
          compact
          colors={colors}
          icon="ArrowLeft"
          label=""
          accessibleLabel={tr("Back to reports")}
          onPress={back}
        />
      )}
      <View style={styles.headingCopy}>
        <Text numberOfLines={1} accessibilityRole="header" style={appearance.headingTitle}>
          {title}
        </Text>
        {file && (
          <Text numberOfLines={1} ellipsizeMode="middle" style={appearance.detail}>
            {file.path} · {shortSize(file.size)}
          </Text>
        )}
      </View>
      {file && (
        <Button
          colors={colors}
          compact={compact}
          icon="ExternalLink"
          label={compact ? "" : tr("Open source file")}
          accessibleLabel={tr("Open source file")}
          onPress={showSource}
        />
      )}
    </View>
  );
}

function PreviewPane({
  colors,
  tr,
  compact,
  appearance,
  target,
  preview,
  html,
  select,
  openSource,
}: Strings & {
  compact: boolean;
  appearance: ReportStyles;
  target?: ReportTarget;
  preview: Preview;
  html: EditorAsset;
  select: OnSelect;
  openSource: OpenSource;
}) {
  const loaded = preview.data;
  const line = target?.line;
  const lastPosition = useRef<{ path: string; line: number } | undefined>(undefined);
  const onLine = useCallback(
    (cursor: number) => {
      if (loaded) lastPosition.current = { path: loaded.absolutePath, line: cursor };
    },
    [loaded],
  );
  const showSource = useCallback(() => {
    if (!loaded) return;
    const position = lastPosition.current;
    openSource(loaded.absolutePath, position?.path === loaded.absolutePath ? position.line : line);
  }, [loaded, openSource, line]);
  const back = useCallback(() => select(undefined), [select]);
  const title = loaded?.file.name ?? target?.path.split("/").at(-1) ?? tr("Read-only preview");
  const status = describePreview(target, preview, html, tr);
  const text = loaded?.status === "ready" ? loaded.text : undefined;
  const loading =
    target && (preview.isPending || (text !== undefined && supportsPreview && html.isPending));
  return (
    <View style={styles.panel}>
      <PreviewHeading
        colors={colors}
        tr={tr}
        compact={compact}
        appearance={appearance}
        title={title}
        file={loaded?.file}
        back={back}
        showSource={showSource}
      />
      {html.data && supportsPreview && (
        <View style={text === undefined ? styles.hidden : styles.panel}>
          <MonacoFrame
            colors={colors}
            tr={tr}
            html={html.data.html}
            document={text}
            line={line ?? 1}
            onLine={onLine}
          />
        </View>
      )}
      {Boolean(status) && (
        <View style={styles.status}>
          <Notice colors={colors} error={preview.isError || html.isError}>
            {status}
          </Notice>
        </View>
      )}
      {loading && <Loading />}
    </View>
  );
}

export function Reports({
  colors,
  tr,
  compact,
  hostId,
  workspaceId,
  target,
  select,
  openSource,
}: Pick<SharedProps, "colors" | "tr" | "compact" | "hostId" | "workspaceId"> & {
  target?: ReportTarget;
  select: OnSelect;
  openSource: OpenSource;
}) {
  const appearance = useColors(colors);
  const list = useRpc(edaReportList);
  const read = useRpc(edaReportRead);
  const loadEditor = useRpc(edaReportEditor);
  const catalog = useQuery({
    queryKey: ["eda-toolbox", hostId, workspaceId, "report-library"],
    queryFn: () => list({ workspaceId }),
    staleTime: 15_000,
    retry: false,
  });
  const path = target?.path;
  const preview = useQuery({
    queryKey: ["eda-toolbox", hostId, workspaceId, "report-preview", path],
    enabled: !!path,
    queryFn: () => read({ workspaceId, path: path! }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const html = useQuery({
    queryKey: ["eda-toolbox", hostId, "monaco-report-editor"],
    queryFn: () => loadEditor({}),
    enabled: !!supportsPreview && preview.data?.status === "ready",
    staleTime: Infinity,
    retry: false,
  });
  const { refetch: refreshCatalog } = catalog;
  const { refetch: refreshReport } = preview;
  const refresh = useCallback(() => {
    void refreshCatalog();
    if (path) void refreshReport();
  }, [refreshCatalog, path, refreshReport]);
  const showCatalog = !compact || !target;
  const showPreview = !compact || !!target;
  return (
    <View testID="eda-reports" style={appearance.surface}>
      <CatalogPane
        colors={colors}
        tr={tr}
        compact={compact}
        catalog={catalog}
        visible={showCatalog}
        appearance={appearance}
        selection={preview.data?.file.path ?? path}
        select={select}
        refresh={refresh}
      />
      {showPreview && (
        <PreviewPane
          colors={colors}
          tr={tr}
          compact={compact}
          target={target}
          appearance={appearance}
          preview={preview}
          html={html}
          select={select}
          openSource={openSource}
        />
      )}
    </View>
  );
}
