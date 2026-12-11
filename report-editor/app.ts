import { editor, languages, Range, Selection } from "monaco-editor/editor/editor.api.js";
// oxlint-disable-next-line import/no-unassigned-import -- Registers Monaco’s built-in Find command.
import "monaco-editor/editor/contrib/find/browser/findController.js";
import "./layout.css";
import {
  classifyReportLine,
  distributionMarkers,
  markerKinds,
  nearestMarker,
  scanReportMarkers,
  stripAnsi,
  type MarkerKind,
  type ReportMarker,
} from "./markers";

declare const reportEditorWorker: string;
const workerURL = URL.createObjectURL(new Blob([reportEditorWorker], { type: "text/javascript" }));
Object.assign(globalThis, { MonacoEnvironment: { getWorker: () => new Worker(workerURL) } });

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const root = get("editor");
const controls = get("controls");
const filter = get<HTMLSelectElement>("filter");
const previous = get<HTMLButtonElement>("previous");
const next = get<HTMLButtonElement>("next");
const find = get<HTMLButtonElement>("find");
const jump = get<HTMLInputElement>("jump");
const go = get<HTMLButtonElement>("go");
const position = get("position");
const ruler = get<HTMLButtonElement>("overview");
const canvas = get<HTMLCanvasElement>("distribution");
const viewport = get("viewport");

const light = {
  error: "bf333b",
  warning: "925707",
  timing: "195da3",
  drc: "a05519",
  coverage: "7746a4",
  area: "a13975",
  success: "247249",
};
const dark = {
  error: "ff888d",
  warning: "f4c26b",
  timing: "92c6fd",
  drc: "f4a675",
  coverage: "d6adff",
  area: "f3a0d1",
  success: "8bd3a2",
};
const language = "eda-report";
languages.register({ id: language });
languages.setTokensProvider(language, {
  getInitialState: () => state,
  tokenize(line) {
    return {
      tokens: [{ startIndex: 0, scopes: classifyReportLine(line) ?? "report" }],
      endState: state,
    };
  },
});
const state = { clone: () => state, equals: (other: unknown) => other === state };
for (const [isDark, palette] of [
  [false, light],
  [true, dark],
] as const) {
  editor.defineTheme(isDark ? "report-dark" : "report-light", {
    base: isDark ? "vs-dark" : "vs",
    inherit: true,
    colors: {},
    rules: markerKinds.map((token) => ({ token, foreground: palette[token] })),
  });
}

const view = editor.create(root, {
  model: null,
  theme: "report-light",
  readOnly: true,
  domReadOnly: true,
  automaticLayout: true,
  glyphMargin: false,
  folding: false,
  wordWrap: "off",
  scrollBeyondLastLine: false,
  renderLineHighlight: "all",
  fontSize: 13,
  lineHeight: 20,
  lineNumbersMinChars: 5,
  links: false,
  contextmenu: false,
  quickSuggestions: false,
  wordBasedSuggestions: "off",
  occurrencesHighlight: "off",
  selectionHighlight: false,
  matchBrackets: "never",
  hover: { enabled: "off" },
  minimap: {
    enabled: true,
    renderCharacters: false,
    maxColumn: 72,
    size: "fit",
    showSlider: "always",
  },
  scrollbar: {
    verticalScrollbarSize: 10,
    horizontalScrollbarSize: 10,
    alwaysConsumeMouseWheel: false,
  },
  find: { addExtraSpaceOnTop: false, seedSearchStringFromSelection: "selection" },
});
const overview = view.createDecorationsCollection();
const lane = editor.OverviewRulerLane;
let palette = light;
let lineCount = 1;
let markers: ReportMarker[] = [];
let visibleMarkers = markers;
let frame = 0;
let fitFrame = 0;
let wantedLine = 1;
let activeLine = 1;
let words: Record<string, string> = {};
let pending: string[] = [];
let documentId: number | undefined;
let hasReport = false;

function label(key: string, fallback: string) {
  return typeof words[key] === "string" ? words[key] : fallback;
}
const color = (kind: MarkerKind) => "#" + palette[kind];
const kindLabels = () =>
  markerKinds.map((kind) => [kind, label(kind, kind[0]!.toUpperCase() + kind.slice(1))] as const);

function selectFilter() {
  visibleMarkers = filter.value
    ? markers.filter((marker) => marker.kind === filter.value)
    : markers;
  previous.disabled = next.disabled = visibleMarkers.length === 0;
  const sampled = distributionMarkers(visibleMarkers, lineCount, 460);
  overview.set(
    sampled.map(({ kind, line }) => ({
      range: new Range(line, 1, line, 1),
      options: {
        overviewRuler: { color: color(kind), position: lane.Full },
        minimap: { color: color(kind), position: editor.MinimapPosition.Gutter },
      },
    })),
  );
  drawDistribution();
}

function drawDistribution() {
  const height = ruler.clientHeight;
  const width = ruler.clientWidth;
  if (height < 1 || width < 1) return;
  const scale = devicePixelRatio || 1;
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const context = canvas.getContext("2d");
  if (!context) return;
  context.scale(scale, scale);
  const sample = distributionMarkers(visibleMarkers, lineCount, Math.ceil(height));
  const laneWidth = (width - 4) / markerKinds.length;
  for (const { line, kind } of sample) {
    context.fillStyle = color(kind);
    const top = lineCount <= 1 ? 0 : ((line - 1) / (lineCount - 1)) * (height - 2);
    const left = filter.value ? 2 : 2 + markerKinds.indexOf(kind) * laneWidth;
    context.fillRect(left, top, filter.value ? width - 4 : laneWidth, 2);
  }
  paintViewport();
}

function paintViewport() {
  const ranges = view.getVisibleRanges();
  if (ranges.length === 0) return;
  const first = ranges[0]!.startLineNumber;
  const last = ranges.at(-1)!.endLineNumber;
  viewport.style.top = ((first - 1) / lineCount) * 100 + "%";
  viewport.style.height = Math.min(100, ((last - first + 1) / lineCount) * 100) + "%";
}

function showPosition() {
  position.textContent =
    label("line", "Line") + " " + activeLine.toLocaleString() + " / " + lineCount.toLocaleString();
}

function reveal(line: number, focus = true) {
  if (!hasReport) return;
  const target = Math.min(lineCount, Math.max(1, Math.trunc(line) || 1));
  view.setSelection(new Selection(target, 1, target, 1));
  view.revealLineInCenter(target, editor.ScrollType.Immediate);
  window.parent.postMessage({ type: "report-line", line: target }, "*");
  if (focus) view.focus();
}

function step(direction: -1 | 1) {
  if (!visibleMarkers.length) return;
  const line = view.getPosition()?.lineNumber ?? 1;
  // Look just outside the current line, then wrap if the end of the file is reached.
  let low = 0;
  let high = visibleMarkers.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (visibleMarkers[mid]!.line < line || (direction > 0 && visibleMarkers[mid]!.line === line))
      low = mid + 1;
    else high = mid;
  }
  const index = (low + (direction < 0 ? -1 : 0) + visibleMarkers.length) % visibleMarkers.length;
  reveal(visibleMarkers[index]!.line);
}

function updateControls() {
  document.title = label("title", "EDA report preview");
  controls.setAttribute("aria-label", document.title);
  filter.setAttribute("aria-label", label("filter", "Filter report markers"));
  ruler.title = label("overview", "Report marker distribution. Click a mark to jump to its line.");
  ruler.setAttribute("aria-label", ruler.title);
  controls.querySelector("span")!.textContent = label("markers", "Markers");
  view.updateOptions({ ariaLabel: document.title });
  previous.title = label("previous", "Previous marker");
  next.title = label("next", "Next marker");
  previous.setAttribute("aria-label", previous.title);
  next.setAttribute("aria-label", next.title);
  find.textContent = label("find", "Find");
  jump.placeholder = label("line", "Line");
  jump.setAttribute("aria-label", label("goToLine", "Go to line"));
  go.textContent = label("go", "Go");
  const counts = Object.fromEntries(markerKinds.map((kind) => [kind, 0])) as Record<
    MarkerKind,
    number
  >;
  for (const { kind } of markers) counts[kind] += 1;
  const selected = filter.value;
  filter.replaceChildren(
    new Option(label("all", "All") + " · " + markers.length.toLocaleString(), ""),
  );
  for (const [kind, title] of kindLabels()) {
    if (counts[kind]) filter.add(new Option(title + " · " + counts[kind].toLocaleString(), kind));
  }
  filter.value = counts[selected as MarkerKind] ? selected : "";
  jump.max = String(lineCount);
  showPosition();
}

function setReport(value: string, id: number) {
  // Remove terminal color escapes without removing lines or interpreting report text as HTML.
  const text = stripAnsi(value);
  ({ markers, lineCount } = scanReportMarkers(text));
  const old = view.getModel();
  view.setModel(editor.createModel(text, language));
  old?.dispose();
  hasReport = true;
  filter.value = "";
  updateControls();
  selectFilter();
  reveal(wantedLine, false);
  cancelAnimationFrame(fitFrame);
  fitFrame = requestAnimationFrame(() => {
    view.layout();
    reveal(wantedLine, false);
    drawDistribution();
  });
  window.parent.postMessage({ type: "report-rendered", id }, "*");
}

filter.addEventListener("change", selectFilter);
previous.addEventListener("click", () => step(-1));
next.addEventListener("click", () => step(1));
find.addEventListener("click", () => {
  view.focus();
  void view.getAction("actions.find")?.run();
});
function jumpToLine() {
  if (jump.value) reveal(Number(jump.value));
}
go.addEventListener("click", jumpToLine);
jump.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    jumpToLine();
  }
});
ruler.addEventListener("click", (event) => {
  if (!event.detail) {
    step(1);
    return;
  }
  const bounds = ruler.getBoundingClientRect();
  const line =
    Math.round(((event.clientY - bounds.top) / Math.max(1, bounds.height)) * (lineCount - 1)) + 1;
  reveal(nearestMarker(visibleMarkers, line)?.line ?? line);
});
view.onDidScrollChange(() => {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(paintViewport);
});
view.onDidChangeCursorPosition(({ position: cursor }) => {
  activeLine = cursor.lineNumber;
  showPosition();
  window.parent.postMessage({ type: "report-line", line: activeLine }, "*");
});
const resize = new ResizeObserver(drawDistribution);
resize.observe(ruler);
window.addEventListener(
  "pagehide",
  () => {
    resize.disconnect();
    const model = view.getModel();
    view.dispose();
    model?.dispose();
    URL.revokeObjectURL(workerURL);
  },
  { once: true },
);

window.addEventListener("message", (event) => {
  if (event.source !== window.parent || !event.data) return;
  const data = event.data;
  if (data.type === "report-init") {
    words = typeof data.labels === "object" && data.labels ? data.labels : {};
    palette = data.dark ? dark : light;
    document.documentElement.classList.toggle("dark", !!data.dark);
    editor.setTheme(data.dark ? "report-dark" : "report-light");
    updateControls();
    selectFilter();
  } else if (data.type === "report-start" && Number.isSafeInteger(data.id)) {
    documentId = data.id;
    pending = [];
    wantedLine = Number.isSafeInteger(data.line) ? data.line : 1;
  } else if (data.id === documentId && documentId !== undefined) {
    if (data.type === "report-chunk" && typeof data.text === "string") pending.push(data.text);
    else if (data.type === "report-end") {
      documentId = undefined;
      const content = pending.join("");
      pending = [];
      setReport(content, data.id);
    }
  }
});
window.parent.postMessage({ type: "report-editor-ready" }, "*");
