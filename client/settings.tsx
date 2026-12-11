import { type PluginSurfaceProps, useSettings } from "@getpaseo/plugin/client";
import {
  Loading,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  type SettingsInputHandle,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import { config, tools } from "../shared/eda";
import { useLabels } from "./labels";
import { ApiProviders } from "./api-providers";
import { toolLabels } from "./model";
import { PathActions, PathProvider } from "./paths";
import { Button, Notice, width } from "./ui";

const settingsBody = {
  ...width,
  maxWidth: 760,
  paddingHorizontal: 16,
  paddingVertical: 18,
  gap: 20,
} as const;
const settingsSections = { gap: 22 } as const;
type Tool = (typeof tools)[number];

const groups = [
  { label: "Synthesis and timing", tools: ["dc", "pt", "sta"] },
  { label: "Simulation", tools: ["vcs", "verilator", "iverilog", "vvp"] },
  { label: "Verification and physical design", tools: ["vc_static", "vc_formal", "innovus"] },
] as const satisfies readonly { label: string; tools: readonly (typeof tools)[number][] }[];

export function ToolboxSettings({ theme, layout, host }: PluginSurfaceProps) {
  const tr = useLabels();
  const settings = useSettings(config);
  const colors = theme.colors;
  const surface = useMemo(() => ({ backgroundColor: colors.surface0 }), [colors.surface0]);
  const { reset: resetSettings } = settings;
  const reset = useCallback(() => void resetSettings(), [resetSettings]);
  let body: ReactNode = <Loading />;
  if (settings.status === "ready")
    body = (
      <SettingsForm
        key={settings.revision}
        theme={theme}
        compact={layout.compact}
        settings={settings}
      />
    );
  if (settings.status === "error" || settings.status === "invalid")
    body = (
      <>
        <Notice colors={colors} error>
          {settings.error}
        </Notice>
        {settings.status === "invalid" && (
          <Button
            colors={colors}
            compact={layout.compact}
            label={tr("Reset settings")}
            onPress={reset}
          />
        )}
      </>
    );
  return (
    <PathProvider hostId={host.id}>
      <ScrollView style={surface} contentContainerStyle={settingsBody}>
        {body}
        <ApiProviders hostId={host.id} />
      </ScrollView>
    </PathProvider>
  );
}

function SettingsForm({
  theme,
  compact,
  settings,
}: Pick<PluginSurfaceProps, "theme"> & {
  compact: boolean;
  settings: Extract<ReturnType<typeof useSettings<typeof config.schema>>, { status: "ready" }>;
}) {
  const tr = useLabels();
  const [values, setValues] = useState(settings.values);
  const [concurrency, setConcurrency] = useState(String(values.maxConcurrent));
  const maxConcurrent = Number(concurrency);
  const valid = Number.isInteger(maxConcurrent) && maxConcurrent >= 1 && maxConcurrent <= 16;
  const dirty =
    maxConcurrent !== settings.values.maxConcurrent ||
    values.agentTools !== settings.values.agentTools ||
    tools.some((tool) => (values.commands[tool] ?? "") !== (settings.values.commands[tool] ?? ""));
  const toggle = useCallback(
    (agentTools: boolean) => setValues((current) => ({ ...current, agentTools })),
    [],
  );
  const setCommand = useCallback(
    (tool: Tool, value: string) =>
      setValues((current) => ({
        ...current,
        commands: { ...current.commands, [tool]: value },
      })),
    [],
  );
  const { save, revision } = settings;
  const submit = useCallback(
    () => void save({ ...values, maxConcurrent }, revision),
    [save, revision, values, maxConcurrent],
  );
  return (
    <View style={settingsSections}>
      <SettingsSection title={tr("Job settings")}>
        <SettingsCard>
          <SettingsSwitch
            label={tr("Enable EDA jobs and verification for agents")}
            hint={tr(
              "Agents can edit project settings and generate scripts without enabling jobs.",
            )}
            value={values.agentTools}
            disabled={settings.saving}
            onValueChange={toggle}
          />
          <SettingsInput
            label={tr("Maximum concurrent jobs")}
            initialValue={concurrency}
            onChangeText={setConcurrency}
            disabled={settings.saving}
            error={valid ? null : tr("Enter a whole number from 1 to 16.")}
          />
        </SettingsCard>
      </SettingsSection>
      <Notice colors={theme.colors}>
        {tr(
          "Provide absolute paths for the tools available on this host. An empty field disables that tool.",
        )}
      </Notice>
      {groups.map((group) => (
        <SettingsSection key={group.label} title={tr(group.label)}>
          <SettingsCard>
            {group.tools.map((tool) => (
              <CommandPath
                colors={theme.colors}
                compact={compact}
                key={tool}
                tool={tool}
                value={values.commands[tool] ?? ""}
                onChange={setCommand}
                placeholder={tr("Not configured")}
                disabled={settings.saving}
              />
            ))}
          </SettingsCard>
        </SettingsSection>
      ))}
      {settings.saveError && (
        <Notice colors={theme.colors} error>
          {settings.saveError}
        </Notice>
      )}
      <SettingsCard>
        <SettingsAction
          label={tr("Host settings")}
          actionLabel={tr("Save settings")}
          disabled={settings.saving || !valid || !dirty}
          onPress={submit}
        />
      </SettingsCard>
    </View>
  );
}

function CommandPath({
  tool,
  colors,
  compact,
  value,
  placeholder,
  disabled,
  onChange,
}: {
  tool: Tool;
  colors: PluginSurfaceProps["theme"]["colors"];
  compact: boolean;
  value: string;
  placeholder: string;
  disabled: boolean;
  onChange(tool: Tool, value: string): void;
}) {
  const input = useRef<SettingsInputHandle>(null);
  const change = useCallback((next: string) => onChange(tool, next), [tool, onChange]);
  const pick = useCallback(
    (next: string) => {
      input.current?.replaceText(next);
      change(next);
    },
    [change],
  );
  return (
    <View style={settingsSections}>
      <SettingsInput
        ref={input}
        label={toolLabels[tool]}
        initialValue={value}
        placeholder={placeholder}
        disabled={disabled}
        onChangeText={change}
      />
      <PathActions
        colors={colors}
        compact={compact}
        value={value}
        directory={false}
        label={toolLabels[tool]}
        change={disabled ? undefined : pick}
      />
    </View>
  );
}
