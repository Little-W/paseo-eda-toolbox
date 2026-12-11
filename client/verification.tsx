import { defineTranslations, useRpc, useTranslation } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { View } from "react-native";
import { z } from "zod";
import type { SharedProps } from "./model";
import { fullPath, PathActions, PathField } from "./paths";
import { Button, Card, Code, Copy, Field, Item, Notice, Section, Tabs, column, rail } from "./ui";

import {
  edaUvmGenerate,
  edaVcsRun,
  edaVcsRuns,
  edaWaveformInspect,
  edaWaveformTrace,
  edaUvmAnalyzeLog,
  edaCoverageEvaluate,
  edaWitnessVerify,
  edaVerdiLaunch,
  object,
} from "../shared/eda";

const labels = {
  verification: ["Verification", "验证"],
  generate: ["Generate UVM", "生成 UVM"],
  run: ["VCS run", "运行 VCS"],
  history: ["Run history", "运行历史"],
  wave: ["Waveform", "波形"],
  reports: ["Reports", "结果检查"],
  verdi: ["Verdi", "Verdi"],
  destination: ["Destination directory", "目标目录"],
  prefix: ["Class prefix", "类名前缀"],
  dut: ["DUT top module", "DUT 顶层模块"],
  tb: ["Testbench top", "测试平台顶层"],
  clock: ["Clock", "时钟"],
  reset: ["Active-low reset", "低电平有效复位"],
  period: ["Clock period (ns)", "时钟周期（ns）"],
  rtl: ["RTL source paths, one per line", "RTL 源文件路径，每行一个"],
  project: ["Generated project directory", "生成的工程目录"],
  case: ["Case name", "用例名称"],
  seed: ["Random seed", "随机种子"],
  test: ["UVM test name", "UVM 测试名称"],
  sequence: ["Sequence", "序列"],
  rtlList: ["RTL filelist", "RTL 文件列表"],
  verifList: ["Verification filelist", "验证文件列表"],
  setup: ["Tool setup script", "工具环境脚本"],
  timeout: ["Timeout (seconds)", "超时时间（秒）"],
  checker: ["Checker pattern", "检查器匹配表达式"],
  monitor: ["Monitor pattern", "监视器匹配表达式"],
  observations: ["Minimum checker observations", "检查器最少执行次数"],
  mode: ["Verification mode", "验证模式"],
  directed: ["Directed", "定向测试"],
  random: ["Constrained random", "约束随机测试"],
  cdv: ["Coverage-driven", "覆盖率驱动"],
  vcdEnable: ["Capture VCD", "生成 VCD"],
  fsdbEnable: ["Capture FSDB", "生成 FSDB"],
  covEnable: ["Collect coverage and run URG", "采集覆盖率并运行 URG"],
  yes: ["Enabled", "启用"],
  no: ["Disabled", "停用"],
  execute: ["Run", "执行"],
  refresh: ["Refresh history", "刷新历史"],
  empty: ["No runs found.", "暂无运行记录。"],
  loading: ["Loading run history…", "正在加载运行历史……"],
  addRtl: ["Add RTL source", "添加 RTL 源文件"],
  openReport: ["Open reports for this run", "打开此运行的结果检查"],
  use: ["Use paths from this run", "使用此运行的路径"],
  vcd: ["VCD file", "VCD 文件"],
  signals: ["Signals, separated by commas", "信号名称，以逗号分隔"],
  ticks: ["Time in VCD ticks", "VCD 时间单位"],
  depth: ["Trace depth", "追踪深度"],
  inspect: ["Inspect waveform", "检查波形"],
  trace: ["Trace signals", "追踪信号"],
  log: ["Simulation log", "仿真日志"],
  analyze: ["Analyze log", "分析日志"],
  witness: ["Verify checker", "验证检查器"],
  exit: ["Simulation exit code", "仿真退出状态"],
  report: ["URG coverage report", "URG 覆盖率报告"],
  functional: ["Functional coverage (%)", "功能覆盖率（%）"],
  line: ["Line coverage (%)", "行覆盖率（%）"],
  toggle: ["Toggle coverage (%)", "翻转覆盖率（%）"],
  branch: ["Branch coverage (%)", "分支覆盖率（%）"],
  assertion: ["Assertion coverage (%)", "断言覆盖率（%）"],
  coverage: ["Evaluate coverage", "评估覆盖率"],
  fsdb: ["FSDB file", "FSDB 文件"],
  db: ["Simulation database directory", "仿真数据库目录"],
  preview: ["Preview command", "预览命令"],
  launch: ["Open Verdi", "打开 Verdi"],
  result: ["Result", "结果"],
  details: ["Show detailed result", "显示详细结果"],
  hide: ["Hide detailed result", "隐藏详细结果"],
  invalid: ["Enter a valid number.", "请输入有效数字。"],
  paths: ["Paths are relative to the selected workspace.", "路径相对于当前工作区。"],
} as const;
const resources = Object.fromEntries(
  Object.entries(labels).map(([key, values]) => [key, values[0]]),
);
const translations = defineTranslations({
  resources: {
    en: resources,
    "zh-CN": Object.fromEntries(Object.entries(labels).map(([key, values]) => [key, values[1]])),
  },
});
type Label = keyof typeof labels;
type SectionName = "generate" | "run" | "history" | "wave" | "reports" | "verdi";
type Values = Record<string, string>;
const list = (value: string) =>
  value
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean);
const optional = (value: string) => value.trim() || undefined;
const number = (value: string, label: string) => {
  const result = Number(value);
  if (!value.trim() || !Number.isFinite(result)) throw new Error(label);
  return result;
};

export function Verification({
  colors,
  compact,
  hostId,
  workspaceId,
  workflowRunId,
  directory,
  tr,
  busy,
  act,
}: SharedProps) {
  const { t } = useTranslation(translations);
  const label = (key: Label) => t(key, { count: 1 });
  const [section, setSection] = useState<SectionName>("generate");
  const [values, setValues] = useState<Values>({
    destination: "uvm_tb",
    prefix: "dut",
    dut: "dut_top",
    tb: "",
    clock: "clk",
    reset: "rst_n",
    period: "10",
    rtl: "",
    project: "uvm_tb",
    case: "smoke",
    seed: "1",
    test: "dut_smoke_test",
    sequence: "dut_smoke_seq",
    rtlList: "vcs_com/rtl.f",
    verifList: "vcs_com/verif.f",
    setup: "",
    timeout: "600",
    checker: "",
    monitor: "",
    observations: "1",
    vcd: "",
    signals: "",
    ticks: "",
    depth: "2",
    log: "",
    exit: "0",
    report: "",
    functional: "",
    line: "",
    toggle: "",
    branch: "",
    assertion: "",
    fsdb: "",
    db: "",
  });
  const [mode, setMode] = useState<"directed" | "constrained_random" | "cdv">("cdv");
  const [vcdEnabled, setVcd] = useState(true);
  const [fsdbEnabled, setFsdb] = useState(true);
  const [coverageEnabled, setCoverage] = useState(true);
  const [results, setResults] = useState<Partial<Record<SectionName, unknown>>>({});
  const [detail, setDetail] = useState(false);
  useEffect(() => {
    setResults({});
    setDetail(false);
    setValues((previous) => ({
      ...previous,
      log: "",
      vcd: "",
      fsdb: "",
      db: "",
      report: "",
      exit: "",
    }));
  }, [hostId, workspaceId, workflowRunId]);
  const generate = useRpc(edaUvmGenerate);
  const run = useRpc(edaVcsRun);
  const history = useRpc(edaVcsRuns);
  const inspect = useRpc(edaWaveformInspect);
  const trace = useRpc(edaWaveformTrace);
  const analyze = useRpc(edaUvmAnalyzeLog);
  const coverage = useRpc(edaCoverageEvaluate);
  const witness = useRpc(edaWitnessVerify);
  const openVerdi = useRpc(edaVerdiLaunch);
  const queryClient = useQueryClient();
  const historyKey = [
    "eda-toolbox",
    hostId,
    workspaceId,
    workflowRunId ?? null,
    "vcs-runs",
  ] as const;
  const runsQuery = useQuery({
    queryKey: historyKey,
    queryFn: () => history({ workspaceId, workflowRunId }),
    enabled: section === "history" && !!workspaceId,
    retry: false,
  });
  const runs = runsQuery.data ?? [];

  const change = (key: string, value: string) =>
    setValues((previous) => ({ ...previous, [key]: value }));
  const v = (key: string) => values[key] ?? "";
  const field = (key: Label, code = false) => (
    <Field
      colors={colors}
      label={label(key)}
      value={v(key)}
      onChange={(value) => change(key, value)}
      code={code}
    />
  );
  const rtlFields = () => (
    <View style={{ gap: 5 }}>
      <Field
        colors={colors}
        label={label("rtl")}
        value={v("rtl")}
        onChange={(value) => change("rtl", value)}
        multiline
        code
      />
      <PathActions
        colors={colors}
        compact={compact}
        base={directory}
        relative
        directory={false}
        label={label("addRtl")}
        value=""
        change={(value) =>
          setValues((previous) => ({
            ...previous,
            rtl: [...list(previous.rtl ?? ""), value].join("\n"),
          }))
        }
      />
    </View>
  );
  const path = (key: Label, isDirectory = false, base = directory) => (
    <PathField
      colors={colors}
      compact={compact}
      base={base}
      relative
      directory={isDirectory}
      label={label(key)}
      value={v(key)}
      change={(value) => change(key, value)}
    />
  );
  const submit = (fn: () => Promise<unknown>) =>
    act(async () => {
      const result = await fn();
      setResults((previous) => ({ ...previous, [section]: result }));
      setDetail(false);
    });
  const fillFromRun = (entry: z.output<typeof object>) => {
    setValues((previous) => ({
      ...previous,
      log: typeof entry.simLog === "string" ? entry.simLog : "",
      vcd: typeof entry.vcdPath === "string" ? entry.vcdPath : "",
      fsdb: typeof entry.fsdbPath === "string" ? entry.fsdbPath : "",
      db: typeof entry.dbDir === "string" ? entry.dbDir : "",
      report: typeof entry.urgReport === "string" ? entry.urgReport : "",
      exit:
        typeof entry.simExit === "number"
          ? String(entry.simExit)
          : typeof entry.compileExit === "number"
            ? String(entry.compileExit)
            : "",
    }));
    setResults((previous) => ({ ...previous, history: entry }));
  };
  const openReports = (entry: z.output<typeof object>) => {
    fillFromRun(entry);
    setSection("reports");
  };
  const common = { workspaceId };
  const numeric = (key: string) => number(v(key), label("invalid"));
  const button = (name: Label, action: () => void, primary = false) => (
    <Button
      colors={colors}
      compact={compact}
      label={label(name)}
      onPress={action}
      disabled={busy || !workspaceId}
      primary={primary}
    />
  );
  const toggle = (name: Label, current: boolean, update: (value: boolean) => void) => (
    <Tabs
      colors={colors}
      compact={compact}
      label={label(name)}
      value={current ? "yes" : "no"}
      onChange={(value) => update(value === "yes")}
      items={[
        { key: "yes", label: label("yes") },
        { key: "no", label: label("no") },
      ]}
    />
  );
  const selected = results[section];
  return (
    <Section colors={colors} label={label("verification")} hint={label("paths")}>
      <Tabs
        colors={colors}
        compact={compact}
        label={label("verification")}
        value={section}
        onChange={(value) => setSection(value as SectionName)}
        items={(["generate", "run", "history", "wave", "reports", "verdi"] as const).map((key) => ({
          key,
          label: label(key),
        }))}
      />
      <Card colors={colors}>
        {section === "generate" && (
          <>
            {path("destination", true)}
            <View style={rail}>
              {(["prefix", "dut", "tb"] as const).map((key) => (
                <View key={key} style={compact ? { width: "100%" } : column}>
                  {field(key)}
                </View>
              ))}
            </View>
            <View style={rail}>
              {(["clock", "reset", "period"] as const).map((key) => (
                <View key={key} style={compact ? { width: "100%" } : column}>
                  {field(key)}
                </View>
              ))}
            </View>
            {rtlFields()}
            {button(
              "generate",
              () =>
                submit(() =>
                  generate({
                    ...common,
                    dest: v("destination"),
                    prefix: v("prefix"),
                    dutTop: v("dut"),
                    tbTop: optional(v("tb")),
                    clock: v("clock"),
                    reset: v("reset"),
                    clockPeriodNs: numeric("period"),
                    rtlFiles: list(v("rtl")),
                  }),
                ),
              true,
            )}
          </>
        )}
        {section === "run" && (
          <>
            {path("project", true)}
            <View style={rail}>
              {(["case", "seed", "tb"] as const).map((key) => (
                <View key={key} style={compact ? { width: "100%" } : column}>
                  {field(key)}
                </View>
              ))}
            </View>
            <View style={rail}>
              {(["test", "sequence", "timeout"] as const).map((key) => (
                <View key={key} style={compact ? { width: "100%" } : column}>
                  {field(key)}
                </View>
              ))}
            </View>
            {path("rtlList", false, fullPath(v("project"), directory))}
            {path("verifList", false, fullPath(v("project"), directory))}
            {path("setup")}
            <View style={rail}>
              {(["checker", "monitor"] as const).map((key) => (
                <View key={key} style={compact ? { width: "100%" } : column}>
                  {field(key, true)}
                </View>
              ))}
              <View style={compact ? { width: "100%" } : column}>{field("observations")}</View>
            </View>
            <Copy colors={colors} quiet>
              {label("mode")}
            </Copy>
            <Tabs
              colors={colors}
              compact={compact}
              label={label("mode")}
              value={mode}
              onChange={(value) => setMode(value as typeof mode)}
              items={[
                { key: "directed", label: label("directed") },
                { key: "constrained_random", label: label("random") },
                { key: "cdv", label: label("cdv") },
              ]}
            />
            <View style={rail}>
              {(
                [
                  ["vcdEnable", vcdEnabled, setVcd],
                  ["fsdbEnable", fsdbEnabled, setFsdb],
                  ["covEnable", coverageEnabled, setCoverage],
                ] as const
              ).map(([key, enabled, update]) => (
                <View key={key} style={compact ? { width: "100%" } : column}>
                  <Copy colors={colors} quiet>
                    {label(key)}
                  </Copy>
                  {toggle(key, enabled, update)}
                </View>
              ))}
            </View>
            {button(
              "execute",
              () =>
                submit(async () => {
                  try {
                    return await run({
                      ...common,
                      caseName: v("case"),
                      workflowRunId,
                      verificationMode: mode,
                      projectDirectory: optional(v("project")),
                      tbTop: optional(v("tb")),
                      uvmTestname: optional(v("test")),
                      sequence: optional(v("sequence")),
                      seed: numeric("seed"),
                      rtlFilelist: v("rtlList"),
                      verifFilelist: v("verifList"),
                      setupScript: optional(v("setup")),
                      timeoutSeconds: numeric("timeout"),
                      checkerPattern: optional(v("checker")),
                      secondaryWitnessPattern: optional(v("monitor")),
                      minObservations: numeric("observations"),
                      enableVcd: vcdEnabled,
                      enableFsdb: fsdbEnabled,
                      enableCoverage: coverageEnabled,
                      coverageTargets: {},
                    });
                  } finally {
                    await queryClient.invalidateQueries({ queryKey: historyKey });
                  }
                }),
              true,
            )}
          </>
        )}
        {section === "history" && (
          <>
            {button("refresh", () => void runsQuery.refetch())}
            {runsQuery.isFetching && (
              <Copy colors={colors} quiet>
                {label("loading")}
              </Copy>
            )}
            {runsQuery.isError && (
              <Notice colors={colors} error>
                {runsQuery.error.message}
              </Notice>
            )}
            {runsQuery.isSuccess && !runsQuery.isFetching && runs.length === 0 && (
              <Copy colors={colors} quiet>
                {label("empty")}
              </Copy>
            )}
            {runs.map((entry, index) => (
              <Item
                key={String(entry.runId ?? index)}
                colors={colors}
                title={String(entry.caseName ?? entry.runId ?? "")}
                detail={String(entry.startedAt ?? "")}
                status={String(entry.status ?? "")}
                onPress={() => fillFromRun(entry)}
              />
            ))}
            {selected &&
              typeof selected === "object" &&
              !Array.isArray(selected) &&
              button("openReport", () => openReports(selected as z.output<typeof object>))}
          </>
        )}
        {section === "wave" && (
          <>
            {path("vcd")}
            {rtlFields()}
            {field("signals")}
            {field("ticks")}
            {field("depth")}
            <View style={rail}>
              {button("inspect", () =>
                submit(() =>
                  inspect({
                    ...common,
                    vcdPath: v("vcd"),
                    signals: list(v("signals")),
                    centerTime: v("ticks").trim() ? numeric("ticks") : undefined,
                    windowSize: 12,
                    format: "hex",
                  }),
                ),
              )}
              {button(
                "trace",
                () =>
                  submit(() =>
                    trace({
                      ...common,
                      vcdPath: v("vcd"),
                      rtlPaths: list(v("rtl")),
                      targetSignals: list(v("signals")),
                      mismatchTime: v("ticks").trim() ? numeric("ticks") : undefined,
                      traceLevel: numeric("depth"),
                      windowSize: 12,
                    }),
                  ),
                true,
              )}
            </View>
          </>
        )}
        {section === "reports" && (
          <>
            {path("log")}
            {field("exit")}
            {field("checker", true)}
            {field("monitor", true)}
            {field("observations")}
            <View style={rail}>
              {button("analyze", () =>
                submit(() =>
                  analyze({ ...common, logPath: v("log"), vcdPath: optional(v("vcd")) }),
                ),
              )}
              {button("witness", () =>
                submit(() =>
                  witness({
                    ...common,
                    logPath: v("log"),
                    exitCode: numeric("exit"),
                    checkerPattern: optional(v("checker")),
                    secondaryWitnessPattern: optional(v("monitor")),
                    minObservations: numeric("observations"),
                    requireCompletionMarker: true,
                  }),
                ),
              )}
            </View>
            {path("report")}
            <View style={rail}>
              {(["functional", "line", "toggle", "branch", "assertion"] as const).map((key) => (
                <View key={key} style={{ flexGrow: 1, flexBasis: 185, minWidth: 0 }}>
                  <Field
                    colors={colors}
                    compact={compact}
                    label={label(key)}
                    value={v(key)}
                    onChange={(next) => setValues((current) => ({ ...current, [key]: next }))}
                    numeric
                  />
                </View>
              ))}
            </View>
            {button(
              "coverage",
              () =>
                submit(() =>
                  coverage({
                    ...common,
                    coverageReportPath: v("report"),
                    verificationMode: mode,
                    logPath: optional(v("log")),
                    checkerPattern: optional(v("checker")),
                    secondaryWitnessPattern: optional(v("monitor")),
                    targets: Object.fromEntries(
                      (["functional", "line", "toggle", "branch", "assertion"] as const)
                        .filter((key) => v(key).trim())
                        .map((key) => [key, numeric(key)]),
                    ),
                    waivers: [],
                    unrExclusions: [],
                    vplanItems: [],
                    seedRuns: [],
                  }),
                ),
              true,
            )}
          </>
        )}
        {section === "verdi" && (
          <>
            {path("fsdb")}
            {path("db", true)}
            {path("setup")}
            <View style={rail}>
              {button("preview", () =>
                submit(() =>
                  openVerdi({
                    ...common,
                    fsdbPath: v("fsdb"),
                    dbDir: optional(v("db")),
                    setupScript: optional(v("setup")),
                    dryRun: true,
                  }),
                ),
              )}
              {button(
                "launch",
                () =>
                  submit(() =>
                    openVerdi({
                      ...common,
                      fsdbPath: v("fsdb"),
                      dbDir: optional(v("db")),
                      setupScript: optional(v("setup")),
                      dryRun: false,
                    }),
                  ),
                true,
              )}
            </View>
          </>
        )}
      </Card>
      {selected !== undefined && (
        <Card colors={colors}>
          <Copy colors={colors} strong>
            {label("result")}
          </Copy>
          {section === "run" &&
            typeof selected === "object" &&
            selected !== null &&
            !Array.isArray(selected) &&
            button("openReport", () => openReports(selected as z.output<typeof object>))}
          <Result
            value={selected}
            colors={colors}
            compact={compact}
            directory={directory}
            tr={tr}
          />
          {button(detail ? "hide" : "details", () => setDetail(!detail))}
          {detail && <Code colors={colors}>{JSON.stringify(selected, null, 2)}</Code>}
        </Card>
      )}
    </Section>
  );
}

function Result({
  value,
  colors,
  compact,
  directory,
  tr,
}: Pick<SharedProps, "colors" | "compact" | "directory" | "tr"> & { value: unknown }) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return <Code colors={colors}>{JSON.stringify(value, null, 2)}</Code>;
  const data = value as Record<string, unknown>;
  const main = [
    "verdict",
    "status",
    "compileExit",
    "compileTimedOut",
    "simExit",
    "urgExit",
    "urgIssue",
    "score",
    "signalCount",
    "timescale",
    "endTime",
    "fileCount",
    "runId",
  ];
  const paths = [
    "destDir",
    "directory",
    "compileLog",
    "simLog",
    "vcdPath",
    "fsdbPath",
    "dbDir",
    "urgReport",
    "urgLog",
  ];
  const issues = Array.isArray(data.findings)
    ? data.findings
    : Array.isArray(data.gaps)
      ? data.gaps
      : [];
  return (
    <View style={{ gap: 8 }}>
      {main
        .filter((key) => data[key] !== undefined && data[key] !== null)
        .map((key) => (
          <Copy colors={colors} key={key}>
            {tr(key)} · {String(data[key])}
          </Copy>
        ))}
      {paths
        .filter((key) => typeof data[key] === "string" && data[key])
        .map((key) => (
          <View key={key}>
            <Copy colors={colors} quiet>
              {tr(key)} · {String(data[key])}
            </Copy>
            <PathActions
              colors={colors}
              compact={compact}
              value={String(data[key])}
              base={directory}
              directory={key === "destDir" || key === "directory" || key === "dbDir"}
            />
          </View>
        ))}
      {["counts", "metrics", "coverage", "witness"].map((name) => {
        const group = data[name];
        if (!group || typeof group !== "object" || Array.isArray(group)) return null;
        const fields = Object.entries(group).filter(
          ([, item]) => item === null || ["string", "number", "boolean"].includes(typeof item),
        );
        return fields.length > 0 ? (
          <View key={name} style={{ gap: 4 }}>
            <Copy colors={colors} strong>
              {tr(name)}
            </Copy>
            {fields.map(([key, item]) => (
              <Copy colors={colors} quiet key={key}>
                {tr(key)} · {item === null ? "—" : String(item)}
              </Copy>
            ))}
          </View>
        ) : null;
      })}
      {issues.map((issue, index) => (
        <Copy colors={colors} key={index}>
          {typeof issue === "object" && issue
            ? String(
                Reflect.get(issue, "title") ??
                  Reflect.get(issue, "target") ??
                  JSON.stringify(issue),
              )
            : String(issue)}
        </Copy>
      ))}
      {typeof data.tabular === "object" &&
        data.tabular &&
        typeof Reflect.get(data.tabular, "tableText") === "string" && (
          <Code colors={colors}>{Reflect.get(data.tabular, "tableText") as string}</Code>
        )}
    </View>
  );
}
