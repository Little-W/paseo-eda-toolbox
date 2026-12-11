import { useRpc } from "@getpaseo/plugin/client";
import { Icon, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Pressable,
  Text,
  View,
  type PressableStateCallbackType,
  type ViewStyle,
} from "react-native";
import { edaFlowConfiguration, object } from "../shared/eda";
import {
  configurationSections,
  fillFlowDefaults,
  sdcMatches,
  readValue,
  schemaAt,
  writeValue,
  type ConfigurationPage,
  type ConfigurationSection,
  type JsonObject,
  type JsonValue,
} from "../shared/flow-form";
import { entries, record, text, type RecordValue, type SharedProps } from "./model";
import { SlideIn } from "./motion";
import { ParameterField, ParameterGrid } from "./parameter-fields";
import { labelForParameter } from "./parameter-labels";
import { Button, Card, Copy, Field, Notice, Tabs, rail, type Colors } from "./ui";

const firstSection = configurationSections[0]!;
const firstPage = firstSection.pages[0]!;
const main = { flex: 1, minWidth: 0, gap: 12 } as const;
const side = { width: 216, gap: 7, flexShrink: 0 } as const;
const row = { flexDirection: "row", alignItems: "flex-start", gap: 15 } as const;
const stack = { gap: 12 } as const;
const viewport = { gap: 12, overflow: "hidden" } as const;
const searchResults = { gap: 7 } as const;

const pageHints: Record<string, string> = {
  rtl: "Select source files or a file list, then check the top module and clock used by generation.",
  clocks:
    "Choose the SDC mode and stage, then define clocks. The mode and stage only filter records in generated SDC.",
  io: "Select input or output and choose a clock name defined on the Clocks page. Provide at least one delay bound.",
  exceptions:
    "Each path constraint or timing exception applies only to its mode and stage. Review the rule before marking it approved.",
  inputs:
    "Library and adapter paths belong to the project source root. RTL paths use the RTL source directory.",
  stages: "Enable the drivers and reports you need. Generation does not run the selected tools.",
  scan: "Use port names from the RTL or mapped design. Review the scan chain count and active levels before insertion.",
  protocol:
    "Choose generated or custom test protocol. An empty option keeps the configured tool behavior.",
  "tessent-insertion":
    "Optional fields retain the values in the supplied Tessent template. Relative paths in these advanced fields start at the generated bundle.",
  "tessent-mbist":
    "Enter actual memory instances, models and test clocks. A blank field leaves the Tessent setting unchanged.",
  entry:
    "Choose the Innovus starting point. A netlist supports staged initialization. An existing floorplan DEF can start the complete physical flow.",
  floorplan:
    "Use dimensions and macro names checked against the LEF and Innovus inventory. The result is a candidate floorplan.",
  corners:
    "Register the actual timing libraries and RC model files before defining constraint modes and analysis views.",
  views: "Setup and hold views must use names defined in the analysis-view list.",
};

function MenuRow({
  colors,
  icon,
  label,
  detail,
  selected,
  onPress,
  compact,
}: {
  colors: Colors;
  icon?: string;
  label: string;
  detail?: string;
  selected?: boolean;
  onPress(): void;
  compact: boolean;
}) {
  const style = (state: PressableStateCallbackType): ViewStyle => {
    const borderColor = compact ? colors.border : colors.surface1;
    const highlighted = selected || state.pressed || ("hovered" in state && state.hovered);
    return {
      ...rail,
      flexWrap: "nowrap",
      paddingHorizontal: 10,
      paddingVertical: compact ? 11 : 8,
      borderRadius: 8,
      minHeight: compact ? 52 : 36,
      borderWidth: 1,
      borderColor,
      borderLeftWidth: 2,
      borderLeftColor: selected ? colors.accent : borderColor,
      backgroundColor: highlighted ? colors.surface2 : colors.surface1,
    };
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={style}
    >
      {icon && (
        <Icon name={icon} size={17} color={selected ? colors.accent : colors.foregroundMuted} />
      )}
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text
          style={{
            color: colors.foreground,
            fontSize: compact ? 15 : 13,
            fontWeight: selected ? "700" : "500",
          }}
        >
          {label}
        </Text>
        {detail && (
          <Copy colors={colors} quiet>
            {detail}
          </Copy>
        )}
      </View>
      {compact && <Icon name="ChevronRight" size={17} color={colors.foregroundMuted} />}
    </Pressable>
  );
}

function pageMatches(
  page: ConfigurationPage,
  section: ConfigurationSection,
  terms: string[],
  tr: SharedProps["tr"],
) {
  const searchable = [
    tr(section.title),
    tr(page.title),
    page.title,
    ...page.fields.flatMap((field) => [
      field,
      tr(labelForParameter(field.split(".").at(-1)!)),
      ...Object.keys(schemaAt(field)?.properties ?? {}).flatMap((key) => [
        key,
        tr(labelForParameter(key)),
      ]),
    ]),
  ]
    .join(" ")
    .toLowerCase();
  return terms.every((word) => searchable.includes(word));
}

export interface FlowActions {
  projectId: string;
  saveDisabled: boolean;
  validateDisabled: boolean;
  discardDisabled: boolean;
  defaultsDisabled: boolean;
  note: string;
  fillDefaults(): void;
  save(): void;
  validate(): void;
  discard(): void;
}

interface SettingsProps extends SharedProps {
  project: RecordValue;
  focus?: string;
  focusSerial?: number;
  reload(): Promise<void>;
  onSecondary(value: boolean): void;
  onActions(value: FlowActions | undefined): void;
}

export function FlowConfiguration({
  colors,
  compact,
  workspaceId,
  tr,
  busy,
  act,
  project,
  focus,
  focusSerial,
  onSecondary,
  onActions,
  reload,
}: SettingsProps) {
  const request = useRpc(edaFlowConfiguration);
  const [width, setWidth] = useState(0);
  const narrow = compact || width < 690;
  const [location, locate] = useState({ section: firstSection.id, page: firstPage.id });
  const [mobileOpen, showMobile] = useState(false);
  useEffect(() => {
    onSecondary(narrow && mobileOpen);
    return () => onSecondary(false);
  }, [narrow, mobileOpen, onSecondary]);
  const [query, setQuery] = useState("");
  const [returningToGroups, setReturningToGroups] = useState(false);
  const [issues, setIssues] = useState<RecordValue[]>([]);
  const [note, setNote] = useState("");
  const [checking, setChecking] = useState(false);
  const [draft, setDraft] = useState<{ revision: number; values: JsonObject }>();
  const revision = Number(project.revision);
  const projectId = text(project.id);
  const saved = useMemo(
    () => ({
      design: record(project.design),
      targetLibraries: Array.isArray(project.targetLibraries) ? project.targetLibraries : [],
      toolbox: record(project.toolbox),
      targets: Array.isArray(project.targets) ? project.targets : [],
    }),
    [project.design, project.targetLibraries, project.toolbox, project.targets],
  );
  const data = draft?.values ?? saved;
  const section =
    configurationSections.find((group) => group.id === location.section) ?? firstSection;
  const page = section.pages.find((item) => item.id === location.page) ?? section.pages[0]!;
  const readOnly = project.archived === true;
  const stale = draft !== undefined && draft.revision !== revision;
  const env = {
    colors,
    compact: narrow,
    tr,
    root: text(project.root),
    rtlRoot: text(project.rtlRoot),
    document: data,
  };
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = terms.length
    ? configurationSections.flatMap((group) =>
        group.pages
          .filter((item) => pageMatches(item, group, terms, tr))
          .map((item) => ({ group, item })),
      )
    : [];

  function open(group: ConfigurationSection, item?: ConfigurationPage) {
    const target = item ?? (group.id === section.id ? page : group.pages[0]!);
    locate({ section: group.id, page: target.id });
    if (narrow) showMobile(true);
  }

  useEffect(() => {
    if (!focus) return;
    for (const group of configurationSections) {
      const item = group.pages.find((entry) => entry.id === focus);
      if (item) {
        locate({ section: group.id, page: item.id });
        showMobile(true);
        setQuery("");
        return;
      }
    }
  }, [focus, focusSerial]);

  const fillDefaults = useCallback(() => {
    if (readOnly || busy || checking || stale) return;
    const updated = fillFlowDefaults(data);
    if (JSON.stringify(updated) === JSON.stringify(data)) {
      setNote(tr("All available standard defaults are filled."));
      return;
    }
    setDraft({ revision: draft?.revision ?? revision, values: updated });
    setIssues([]);
    setNote(tr("Standard defaults filled in the draft. Save flow settings to apply them."));
  }, [busy, checking, data, draft?.revision, readOnly, revision, stale, tr]);

  function change(path: string, value: JsonValue | undefined) {
    if (readOnly || busy || checking) return;
    setDraft((current) => ({
      revision: current?.revision ?? revision,
      values: writeValue(current?.values ?? saved, path.split("."), value) as JsonObject,
    }));
    setIssues([]);
    setNote("");
  }

  const send = useCallback(
    (action: "validate" | "save") =>
      act(async () => {
        setChecking(true);
        setIssues([]);
        setNote("");
        try {
          const changes = object.parse(data);
          const result = await request({
            workspaceId,
            command:
              action === "save"
                ? {
                    action,
                    projectId,
                    changes,
                    expectedRevision: draft?.revision ?? revision,
                    replace: true,
                  }
                : { action, projectId, changes, replace: true },
          });
          if (result.valid !== true) {
            setIssues(entries(result.issues));
            return;
          }
          if (action === "save") {
            await reload();
            setDraft(undefined);
          }
          setNote(tr(action === "save" ? "Flow settings saved." : "Configuration is valid."));
        } finally {
          setChecking(false);
        }
      }),
    [act, data, draft?.revision, projectId, reload, request, revision, tr, workspaceId],
  );
  const save = useCallback(() => send("save"), [send]);
  const validate = useCallback(() => send("validate"), [send]);
  const discard = useCallback(() => {
    setDraft(undefined);
    setIssues([]);
    setNote("");
  }, []);
  const pending = busy || checking;
  const saveDisabled = !draft || pending || stale || readOnly;
  const validateDisabled = pending || readOnly;
  const discardDisabled = !draft || pending;
  const defaultsDisabled = pending || stale || readOnly;
  const status = note || (draft ? tr("Unsaved changes") : "");
  useEffect(() => {
    onActions({
      projectId,
      saveDisabled,
      validateDisabled,
      discardDisabled,
      defaultsDisabled,
      note: status,
      fillDefaults,
      save,
      validate,
      discard,
    });
  }, [
    projectId,
    saveDisabled,
    validateDisabled,
    discardDisabled,
    defaultsDisabled,
    status,
    fillDefaults,
    save,
    validate,
    discard,
    onActions,
  ]);
  useEffect(() => () => onActions(undefined), [onActions]);

  function issueText(issue: RecordValue) {
    const field = text(issue.field);
    return field ? `${field} · ${text(issue.message)}` : text(issue.message);
  }

  const navigation =
    narrow && mobileOpen ? null : (
      <View testID="eda-configuration-navigation" style={narrow ? stack : side}>
        <Field
          colors={colors}
          compact={narrow}
          label={tr("Find parameters")}
          value={query}
          onChange={setQuery}
        />
        {terms.length > 0 ? (
          <View style={searchResults}>
            {matches.length === 0 && (
              <Copy colors={colors} quiet>
                {tr("No parameter pages found.")}
              </Copy>
            )}
            {matches.map(({ group, item }) => (
              <MenuRow
                key={item.id}
                compact={narrow}
                colors={colors}
                icon={group.icon}
                label={tr(item.title)}
                detail={tr(group.title)}
                selected={!narrow && item.id === page.id}
                onPress={() => open(group, item)}
              />
            ))}
          </View>
        ) : (
          configurationSections.map((group) => (
            <MenuRow
              key={group.id}
              colors={colors}
              compact={narrow}
              icon={group.icon}
              label={tr(group.title)}
              detail={
                narrow
                  ? group.pages
                      .slice(0, 2)
                      .map((item) => tr(item.title))
                      .join(" · ")
                  : undefined
              }
              selected={!narrow && group.id === section.id}
              onPress={() => open(group)}
            />
          ))
        )}
      </View>
    );

  const selectPage = (id: string) => {
    const item = section.pages.find((entry) => entry.id === id);
    if (item) open(section, item);
  };
  const detail = (
    <>
      {narrow && (
        <View style={rail}>
          <Button
            colors={colors}
            compact
            icon="ArrowLeft"
            label={tr("All parameter groups")}
            onPress={() => {
              setReturningToGroups(true);
              showMobile(false);
            }}
          />
          <Copy colors={colors} quiet>
            {tr(section.title)}
          </Copy>
        </View>
      )}
      <Card colors={colors}>
        {!narrow && section.pages.length > 1 && (
          <Tabs
            colors={colors}
            label={tr("Page in this group")}
            items={section.pages.map((item) => ({ key: item.id, label: tr(item.title) }))}
            value={page.id}
            onChange={selectPage}
            compact={false}
          />
        )}
        <Text
          accessibilityRole="header"
          style={{ color: colors.foreground, fontSize: 18, fontWeight: "700" }}
        >
          {tr(page.title)}
        </Text>
        {pageHints[page.id] && (
          <Copy colors={colors} quiet>
            {tr(pageHints[page.id]!)}
          </Copy>
        )}
        {page.id === "clocks" && <SdcSummary colors={colors} tr={tr} data={data} />}
        {narrow && section.pages.length > 1 && (
          <SettingsSelect
            label={tr("Page in this group")}
            options={section.pages.map((item) => ({ value: item.id, label: tr(item.title) }))}
            value={page.id}
            onValueChange={selectPage}
          />
        )}
      </Card>
      <SlideIn key={page.id} variant="section" testID="eda-parameter-body">
        {(stale || issues.length > 0) && (
          <View style={stack}>
            {stale && (
              <Notice colors={colors} error>
                {tr("The saved project changed. Discard this draft to reload the current values.")}
              </Notice>
            )}
            {issues.length > 0 && (
              <Notice colors={colors} error>
                {tr("Review the configuration fields below.")}
                {"\n"}
                {issues.map(issueText).join("\n")}
              </Notice>
            )}
          </View>
        )}
        <View pointerEvents={readOnly ? "none" : "auto"}>
          <ParameterGrid compact={narrow}>
            {page.fields.map((path) => {
              const schema = schemaAt(path);
              if (!schema) return null;
              const parent = schemaAt(path.split(".").slice(0, -1).join("."));
              const optional =
                schema.default === undefined &&
                !parent?.required?.includes(path.split(".").at(-1)!);
              return (
                <ParameterField
                  key={path}
                  env={env}
                  path={path}
                  schema={schema}
                  optional={optional}
                  value={readValue(data, path.split("."))}
                  update={(next) => change(path, next)}
                />
              );
            })}
          </ParameterGrid>
        </View>
      </SlideIn>
    </>
  );

  return (
    <View
      testID="eda-flow-configuration"
      style={viewport}
      onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}
    >
      <View style={narrow ? stack : row}>
        {narrow && navigation ? (
          <SlideIn key="parameter-groups" direction={returningToGroups ? "back" : "forward"}>
            {navigation}
          </SlideIn>
        ) : (
          navigation
        )}
        {narrow ? (
          mobileOpen && (
            <SlideIn key="parameter-page" style={main}>
              {detail}
            </SlideIn>
          )
        ) : (
          <View style={main}>{detail}</View>
        )}
      </View>
    </View>
  );
}

function SdcSummary({
  colors,
  tr,
  data,
}: Pick<SharedProps, "colors" | "tr"> & { data: JsonObject }) {
  const counts = sdcMatches(data);
  const hasExternalSdc = Boolean(readValue(data, ["toolbox", "constraint_file"]));
  return (
    <View style={{ gap: 4 }}>
      {hasExternalSdc && (
        <Notice colors={colors}>
          {tr(
            "The project supplies an SDC file. These selections apply when the toolbox generates the SDC.",
          )}
        </Notice>
      )}
      <Copy colors={colors} quiet>
        {tr("Matching port constants")}: {counts.caseAnalysis}
      </Copy>
      <Copy colors={colors} quiet>
        {tr("Matching approved path constraints")}: {counts.pathConstraints}
      </Copy>
      <Copy colors={colors} quiet>
        {tr("Matching approved timing exceptions")}: {counts.exceptions}
      </Copy>
    </View>
  );
}
