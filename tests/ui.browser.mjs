import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const pluginRoot = fileURLToPath(new URL("..", import.meta.url));
const sourceRoot = resolve(process.env.PASEO_SOURCE_ROOT ?? resolve(pluginRoot, "../.."));
const { chromium } = createRequire(pathToFileURL(join(sourceRoot, "package.json")))("playwright");
const fromSource = (file) => import(pathToFileURL(join(sourceRoot, file)).href);
const [{ DaemonClient }, { createTestPaseoDaemon }, hostRegistryModule, hostRoutesModule] =
  await Promise.all([
    fromSource("packages/server/src/server/test-utils/daemon-client.ts"),
    fromSource("packages/server/src/server/test-utils/paseo-daemon.ts"),
    fromSource("packages/app/e2e/support/helpers/daemon-registry.ts"),
    fromSource("packages/app/src/utils/host-routes.ts"),
  ]);

const hostRegistry = hostRegistryModule.default ?? hostRegistryModule;
const hostRoutes = hostRoutesModule.default ?? hostRoutesModule;

const home = await mkdtemp(join(tmpdir(), "paseo-eda-ui-"));
const workspace = join(home, "workspace");
const appVersion = "0.20.2";
let daemon;
let client;
let browser;
let page;
const screenshots = process.env.EDA_UI_SCREENSHOTS;
const transitionSamples = (label) =>
  page.evaluate(async (heading) => {
    const frame = () => new Promise(requestAnimationFrame);
    const samples = [];
    const end = performance.now() + 1_250;
    while (performance.now() < end) {
      await frame();
      const active = Array.from(document.querySelectorAll('[role="heading"]')).find(
        (element) => element.textContent === heading && element.getClientRects().length,
      );
      if (!active) continue;
      let candidate = active.parentElement;
      let translation = 0;
      for (let depth = 0; candidate && depth < 6; depth++, candidate = candidate.parentElement) {
        const transform = getComputedStyle(candidate).transform;
        if (transform !== "none") {
          translation = new DOMMatrix(transform).m41;
          break;
        }
      }
      samples.push(translation);
      if (samples.some((sample) => sample > 0.4) && Math.abs(translation) < 0.2) break;
    }
    return samples;
  }, label);

try {
  await mkdir(workspace);
  await writeFile(join(workspace, "demo.v"), "module demo(input clk); endmodule\n");
  await writeFile(join(workspace, "cell.db"), "fixture library\n");
  await mkdir(join(workspace, "reports"));
  const lines = Array.from({ length: 65_000 }, (_, index) => {
    if (index === 11) return "Warning: missing input delay";
    if (index === 39_999) return "WNS -0.12";
    if (index === 59_999) return "Test coverage 98.90%";
    return "logic detail " + (index + 1);
  });
  lines[4] = '<script>document.body.dataset.executedReportScript="yes"</script>';
  await writeFile(join(workspace, "reports", "setup_timing.rpt"), lines.join("\n"));
  await writeFile(
    join(workspace, "reports", "tessent_atpg.rpt"),
    "Fault coverage: 98.49%\nWarning: ATPG captured value missing\n",
  );
  await writeFile(join(home, "out-of-scope.rpt"), "Private to another workspace\n");
  daemon = await createTestPaseoDaemon({
    daemonVersion: appVersion,
    pluginsEnabled: true,
    mcpEnabled: false,
    paseoHomeRoot: home,
    cleanup: false,
    webUi: {
      enabled: true,
      distDir: process.env.EDA_UI_APP_DIST || "/opt/Paseo/resources/app-dist",
    },
  });
  const base = `http://127.0.0.1:${daemon.port}`;
  client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion });
  await client.connect();
  const existingDirectory = join(home, "existing-project");
  const addedDirectory = join(home, "added-project");
  await Promise.all([mkdir(existingDirectory), mkdir(addedDirectory)]);
  const existing = await client.addProject(existingDirectory);
  assert.equal(existing.error, null);
  const installed = await client.installDirectoryPlugin(pluginRoot);
  assert.equal(installed.status, "running", installed.error);
  const added = await client.addProject(addedDirectory);
  assert.equal(added.error, null);
  const invoke = (method, input) => client.invokePluginRpc("eda-toolbox", method, input);
  const wanted = [existing.project.projectId, added.project.projectId];
  let mirrored;
  for (let seconds = 0; seconds < 100; seconds++) {
    const rows = await invoke("eda.projects", { command: { action: "list" } });
    mirrored = rows.filter((row) => wanted.includes(row.paseoProjectId));
    if (mirrored.length === wanted.length) break;
    await delay(100);
  }
  assert.equal(mirrored?.length, 2, "Paseo projects synchronize before a workspace is opened");
  for (const record of mirrored) {
    assert.equal(record.root, record.workspace);
    assert.equal(record.root, record.rtlRoot);
    assert.equal(record.design.top, "top");
    assert.deepEqual(record.toolbox.source_files, []);
  }
  const addedEda = mirrored.find((record) => record.paseoProjectId === added.project.projectId);
  await client.renameProject(added.project.projectId, "Renamed Paseo project");
  let renamedEda;
  for (let attempt = 0; attempt < 100; attempt++) {
    renamedEda = await invoke("eda.projects", {
      command: { action: "read", projectId: addedEda.id },
    });
    if (renamedEda.name === "Renamed Paseo project") break;
    await delay(100);
  }
  assert.equal(renamedEda.name, "Renamed Paseo project");
  assert.equal(renamedEda.root, addedDirectory);
  const git = (...args) => execFileSync("git", ["-C", workspace, ...args], { stdio: "pipe" });
  git("init", "-b", "main");
  git("add", "demo.v");
  git(
    "-c",
    "user.name=EDA UI",
    "-c",
    "user.email=eda@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "Add design input",
  );
  const ws = await client.createWorkspace({
    source: { kind: "directory", path: workspace },
    title: "EDA UI project",
  });
  assert.ok(ws.workspace?.id, ws.error);
  const workspaceId = ws.workspace.id;
  const { project } = await invoke("eda.projects", {
    command: { action: "sync_workspace", workspaceId },
  });
  assert.equal(
    (
      await invoke("eda.flow.configuration", {
        workspaceId,
        command: {
          action: "save",
          projectId: project.id,
          expectedRevision: project.revision,
          changes: {
            design: { top: "demo" },
            targetLibraries: ["cell.db"],
            toolbox: {
              source_files: ["demo.v"],
              timing: {
                case_analysis: [{ signal: "test_mode", value: "1", mode: "scan_shift" }],
                path_constraints: [
                  {
                    id: "reset",
                    kind: "false_path",
                    from: "rst_n",
                    mode: "scan_shift",
                    stage: "post_scan",
                    approval_status: "approved",
                    reason: "Reset path",
                  },
                ],
              },
            },
          },
        },
      })
    ).valid,
    true,
  );
  const checkout = await client.createWorkspace({
    source: {
      kind: "worktree",
      projectId: ws.workspace.projectId,
      action: "branch-off",
      branchName: "eda-config-check",
      baseBranch: "main",
    },
  });
  assert.ok(checkout.workspace?.id, checkout.error);
  assert.notEqual(checkout.workspace.workspaceDirectory, workspace);
  const sameProject = await invoke("eda.projects", {
    command: { action: "sync_workspace", workspaceId: checkout.workspace.id },
  });
  assert.equal(sameProject.project.id, project.id);
  assert.equal(sameProject.project.root, workspace);
  assert.equal(sameProject.project.design.top, "demo");
  const host = client.getLastServerInfoMessage().serverId;
  const options = process.env.EDA_UI_CHROMIUM
    ? { executablePath: process.env.EDA_UI_CHROMIUM }
    : {};
  browser = await chromium.launch({ ...options, headless: true, args: ["--no-sandbox"] });
  page = await browser.newPage({ locale: "en-US", viewport: { width: 1440, height: 940 } });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && /plugin|exception|Animated/.test(message.text()))
      pageErrors.push(message.text());
  });
  await page.addInitScript(
    (seed) => {
      if (window.top !== window) return;
      localStorage.setItem("@paseo:e2e", "1");
      localStorage.setItem("@paseo:daemon-registry", JSON.stringify([seed]));
    },
    hostRegistry.buildSeededHost({
      serverId: host,
      endpoint: `127.0.0.1:${daemon.port}`,
      nowIso: new Date().toISOString(),
    }),
  );
  await page.goto(base + hostRoutes.buildHostWorkspaceRoute(host, workspaceId));
  const approval = page.getByTestId("plugin-execution-approval-allow");
  const toolboxButton = page.getByRole("button", { name: "EDA Toolbox", exact: true }).first();
  await approval.or(toolboxButton).first().waitFor({ timeout: 30000 });
  if (await approval.isVisible()) await approval.click();
  await toolboxButton.click();
  await page.getByTestId("eda-workbench").waitFor();
  assert.equal(await page.getByTestId("eda-project-select").count(), 0);

  async function validateReports() {
    await page.getByRole("tab", { name: "Reports", exact: true }).click();
    const library = page.getByTestId("eda-reports");
    const timing = library.getByRole("button", { name: "reports/setup_timing.rpt", exact: true });
    const atpg = library.getByRole("button", { name: "reports/tessent_atpg.rpt", exact: true });
    await timing.waitFor();
    assert.equal(await library.getByTestId("eda-report-row").count(), 2);
    const search = library.getByLabel("Search reports", { exact: true });
    await search.fill("tessent");
    await atpg.waitFor();
    assert.equal(await timing.count(), 0);
    await search.fill("");
    await library.getByTestId("eda-report-category").getByRole("button").click();
    await page.getByRole("button", { name: "Timing reports", exact: true }).click();
    await timing.waitFor();
    assert.equal(await atpg.count(), 0);
    await library.getByTestId("eda-report-category").getByRole("button").click();
    await page.getByRole("button", { name: "All report categories", exact: true }).click();
    await timing.click();
    const frame = page.frameLocator(
      'iframe[data-testid="eda-monaco-report"], [data-testid="eda-monaco-report"] iframe',
    );
    const status = frame.locator("#position");
    await status.getByText("Line 1 / 65,000", { exact: true }).waitFor({ timeout: 25_000 });
    await frame.locator(".monaco-editor").waitFor();
    assert.equal(await frame.locator("body").getAttribute("data-executed-report-script"), null);
    await frame.getByRole("button", { name: "Next marker", exact: true }).click();
    await status.getByText("Line 12 / 65,000", { exact: true }).waitFor();
    const warning = frame
      .locator(".view-lines")
      .getByText("Warning: missing input delay", { exact: true });
    await warning.waitFor();
    const warningColor = await warning.evaluate((element) => getComputedStyle(element).color);
    const ordinaryColor = await frame
      .locator(".view-lines")
      .getByText("logic detail 13", { exact: true })
      .evaluate((element) => getComputedStyle(element).color);
    assert.notEqual(warningColor, ordinaryColor);
    const ruler = frame.locator("#overview");
    const rulerBox = await ruler.boundingBox();
    assert.ok(rulerBox);
    await ruler.click({ position: { x: 8, y: rulerBox.height * 0.62 } });
    await status.getByText("Line 40,000 / 65,000", { exact: true }).waitFor();
    await frame.locator(".view-lines").getByText("WNS -0.12", { exact: true }).waitFor();
    const markerFilter = frame.getByLabel("Filter report markers");
    await markerFilter.selectOption("coverage");
    await frame.getByRole("button", { name: "Next marker", exact: true }).click();
    await status.getByText("Line 60,000 / 65,000", { exact: true }).waitFor();
    await frame.getByText("Test coverage 98.90%", { exact: true }).waitFor();
    assert.ok(await frame.locator(".minimap canvas").count());
    await frame.getByRole("spinbutton", { name: "Go to line" }).fill("12");
    await frame.getByRole("button", { name: "Go", exact: true }).click();
    await status.getByText("Line 12 / 65,000", { exact: true }).waitFor();
    await frame.getByRole("button", { name: "Find", exact: true }).click();
    await frame.locator(".find-widget.visible").waitFor();
    await frame.locator(".find-widget.visible textarea").first().fill("WNS -0.12");
    await frame.locator(".find-widget.visible textarea").first().press("Enter");
    await frame.locator(".view-lines").getByText("WNS -0.12", { exact: true }).waitFor();
    await frame.getByLabel("Filter report markers").selectOption("");
    if (screenshots) await page.screenshot({ path: join(screenshots, "eda-reports-desktop.png") });
    // Switching files keeps the same report editor frame.
    await atpg.click();
    await frame.getByText("Fault coverage: 98.49%", { exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await library.getByRole("button", { name: "Back to reports", exact: true }).click();
    await atpg.click();
    await frame.getByText("Fault coverage: 98.49%", { exact: true }).waitFor();
    if (screenshots) await page.screenshot({ path: join(screenshots, "eda-reports-compact.png") });
    await page.setViewportSize({ width: 1440, height: 940 });
    await frame.getByRole("button", { name: "Next marker", exact: true }).click();
    await status.getByText("Line 2 / 3", { exact: true }).waitFor();
    await library.getByRole("button", { name: "Open source file", exact: true }).click();
    await page.waitForURL("**/workspace/" + workspaceId);
    await page.getByText("Warning: ATPG captured value missing", { exact: true }).waitFor();
    await page.getByTestId("sidebar-search").click();
    const command = page.getByTestId("command-center-panel");
    await command.getByTestId("command-center-input").fill("Browse workspace reports");
    await command.getByRole("button", { name: /^Browse workspace reports/ }).click();
    await page
      .getByTestId("eda-reports")
      .getByRole("heading", { name: "Workspace reports" })
      .waitFor();
    await assert.rejects(
      invoke("eda.reports.read", { workspaceId, path: "../out-of-scope.rpt" }),
      /workspace/,
    );
  }
  if (process.env.EDA_UI_ONLY_REPORTS) {
    await validateReports();
    assert.deepEqual(pageErrors, []);
    console.log("Verified Monaco report navigation.");
  } else {
    const editor = page.getByTestId("eda-flow-configuration");
    const button = (name) => editor.getByRole("button", { name, exact: true });
    const actions = page.getByTestId("eda-flow-actions");
    const save = actions.getByRole("button", { name: "Save flow settings", exact: true });
    const fillDefaults = actions.getByRole("button", {
      name: "Fill standard defaults",
      exact: true,
    });
    const validate = actions.getByRole("button", { name: "Validate settings", exact: true });
    const discard = actions.getByRole("button", { name: "Discard draft", exact: true });
    const saved = actions.getByText("Flow settings saved.", { exact: true });
    const savePosition = async () => {
      const { x, y } = (await save.boundingBox()) ?? {};
      return { x: Math.round(x), y: Math.round(y) };
    };
    const heading = (name) => editor.getByRole("heading", { name, exact: true });
    await heading("RTL and top module").waitFor();
    const tab = (name) => editor.getByRole("tab", { name, exact: true });
    const navigation = editor.getByTestId("eda-configuration-navigation");
    const groupPositions = () =>
      navigation.getByRole("button").evaluateAll((buttons) => {
        const sidebarTop = buttons[0].parentElement.getBoundingClientRect().top;
        return buttons.map((button) => ({
          name: button.getAttribute("aria-label"),
          offset: Math.round(button.getBoundingClientRect().top - sidebarTop),
        }));
      });
    const originalPositions = await groupPositions();
    async function assertBottomBar(stacked = false) {
      const footer = await actions.boundingBox();
      const workbench = await page.getByTestId("eda-workbench").boundingBox();
      const scroll = await page.getByTestId("eda-content").boundingBox();
      const [saveBox, defaultsBox, validateBox, discardBox] = await Promise.all(
        [save, fillDefaults, validate, discard].map((control) => control.boundingBox()),
      );
      assert.ok(
        footer && workbench && scroll && saveBox && defaultsBox && validateBox && discardBox,
      );
      assert.ok(Math.abs(footer.y + footer.height - workbench.y - workbench.height) <= 1);
      assert.ok(Math.abs(footer.y - scroll.y - scroll.height) <= 1);
      for (const control of [saveBox, defaultsBox, validateBox, discardBox]) {
        assert.ok(control.y >= footer.y && control.x >= footer.x);
        assert.ok(control.x + control.width <= footer.x + footer.width + 1);
      }
      assert.ok(footer.x + footer.width <= page.viewportSize().width + 1);
      assert.ok(Math.abs(defaultsBox.y - saveBox.y) <= 1);
      assert.ok(Math.abs(saveBox.x - defaultsBox.x - defaultsBox.width - 8) <= 1);
      assert.ok(Math.abs(validateBox.y - discardBox.y) <= 1);
      if (stacked) {
        assert.ok(validateBox.y >= saveBox.y + saveBox.height);
        assert.ok(Math.abs(defaultsBox.width - saveBox.width) <= 1);
      } else {
        assert.ok(Math.abs(validateBox.y - saveBox.y) <= 1);
        assert.ok(discardBox.x + discardBox.width < defaultsBox.x);
      }
    }
    assert.equal(await button("Fill standard defaults").count(), 0);
    await fillDefaults.click();
    await actions
      .getByText("Standard defaults filled in the draft. Save flow settings to apply them.")
      .waitFor();
    const beforeDefaults = await invoke("eda.flow.configuration", {
      workspaceId,
      command: { action: "read", projectId: project.id },
    });
    assert.equal(beforeDefaults.configuration.toolbox.tessent, undefined);
    await save.click();
    await saved.waitFor();
    const afterDefaults = await invoke("eda.flow.configuration", {
      workspaceId,
      command: { action: "read", projectId: project.id },
    });
    assert.equal(
      afterDefaults.configuration.toolbox.tessent.advanced.config.design_id_edt,
      "rtl_edt",
    );
    assert.equal(afterDefaults.configuration.toolbox.tessent.netlist, undefined);
    assert.deepEqual(afterDefaults.configuration.toolbox.source_files, ["demo.v"]);
    assert.equal(afterDefaults.configuration.design.top, "demo");
    await fillDefaults.click();
    await actions.getByText("All available standard defaults are filled.").waitFor();
    await button("Timing constraints").click();
    await heading("Clocks and clock groups").waitFor();
    const mode = button("SDC constraint mode · functional");
    const stage = button("SDC constraint stage · synthesis");
    await editor.getByText("Matching port constants: 0", { exact: true }).waitFor();
    await mode.click();
    await page.getByRole("button", { name: "scan_shift", exact: true }).click();
    await editor.getByText("Matching port constants: 1", { exact: true }).waitFor();
    await stage.click();
    await page.getByRole("button", { name: "post_scan", exact: true }).click();
    await editor.getByText("Matching approved path constraints: 1", { exact: true }).waitFor();
    await button("SDC constraint stage · post_scan").click();
    await page.getByRole("button", { name: "Add a name", exact: true }).click();
    await editor.getByLabel("New name", { exact: true }).fill("post_route");
    await button("Use this name").click();
    await editor.getByText("Matching approved path constraints: 0", { exact: true }).waitFor();
    await editor
      .getByText("Add the clock name, its source port and the period in ns.", { exact: false })
      .waitFor();
    if (screenshots) await page.screenshot({ path: join(screenshots, "eda-guided-sdc.png") });
    await actions.getByRole("button", { name: "Discard draft", exact: true }).click();
    await button("Design inputs").click();
    await heading("RTL and top module").waitFor();
    const originalSave = await savePosition();
    await assertBottomBar();
    assert.equal(originalPositions.length, 8);
    await button("Synthesis").click();
    await heading("Libraries and operating conditions").waitFor();
    assert.deepEqual(
      await groupPositions(),
      originalPositions,
      "Changing groups keeps every sidebar row in place",
    );
    const animatedForm = page.evaluate(async () => {
      const selector = '[data-testid="eda-parameter-body"]';
      const original = document.querySelector(selector);
      const frames = [];
      const deadline = performance.now() + 1500;
      while (performance.now() < deadline) {
        await new Promise(requestAnimationFrame);
        const form = document.querySelector(selector);
        if (!form || form === original) continue;
        const style = getComputedStyle(form);
        const offset =
          style.transform === "none" ? new DOMMatrix() : new DOMMatrix(style.transform);
        frames.push({ x: offset.m41, y: offset.m42, opacity: Number(style.opacity) });
        if (frames.some(({ y }) => y > 0.4) && Math.abs(offset.m42) < 0.1) break;
      }
      return frames;
    });
    await tab("Compile and optimization").click();
    await heading("Compile and optimization").waitFor();
    const frames = await animatedForm;
    assert.ok(
      frames.some(({ y, opacity }) => y > 0.4 && opacity < 0.99),
      "Only the right form has a transition",
    );
    assert.ok(
      frames.every(({ x, y }) => Math.abs(x) < 0.1 && Math.abs(y) <= 6.1),
      "The transition stays within six vertical pixels",
    );
    assert.deepEqual(
      await savePosition(),
      originalSave,
      "Switching tabs keeps the save button in place",
    );
    await button("Synthesis").click();
    await heading("Compile and optimization").waitFor();
    assert.deepEqual(
      await groupPositions(),
      originalPositions,
      "Selecting a group again keeps its current page and sidebar position",
    );
    const compile = editor.getByRole("button", { name: /Compile command · compile_ultra/ });
    const uniquify = editor.getByRole("switch", { name: "Uniquify", exact: true });
    const cpuCores = editor.getByLabel("Synthesis CPU cores", { exact: true });
    const area = editor.getByLabel(/Max area/);
    const selectBox = await compile.boundingBox();
    const switchBox = await uniquify.boundingBox();
    const inputBox = await cpuCores.boundingBox();
    const areaBox = await area.boundingBox();
    assert.ok(selectBox.width > 260 && Math.abs(selectBox.width - inputBox.width) < 2);
    assert.ok(Math.abs(selectBox.height - inputBox.height) < 2);
    assert.ok(
      Math.abs(selectBox.y + selectBox.height / 2 - (switchBox.y + switchBox.height / 2)) < 3,
    );
    assert.ok(Math.abs(inputBox.x - selectBox.x) < 1 && areaBox.x > inputBox.x);
    const unscrolled = await heading("Compile and optimization").boundingBox();
    await editor
      .getByRole("switch", { name: "Shorten module names", exact: true })
      .scrollIntoViewIfNeeded();
    const scrolled = await heading("Compile and optimization").boundingBox();
    assert.ok(scrolled.y < unscrolled.y - 40, "The settings scroll independently of the toolbar");
    assert.deepEqual(
      await savePosition(),
      originalSave,
      "Scrolling the form keeps the save button in place",
    );
    await compile.click();
    await page.getByText("compile_ultra", { exact: true }).last().click();
    const previousUniquify = (
      await invoke("eda.flow.configuration", {
        workspaceId,
        command: { action: "read", projectId: project.id },
      })
    ).configuration.toolbox.generation.uniquify;
    await uniquify.click();
    await cpuCores.fill("6");
    await save.click();
    await saved.waitFor();
    await actions.getByRole("button", { name: "Validate settings", exact: true }).click();
    await actions.getByText("Configuration is valid.", { exact: true }).waitFor();
    assert.deepEqual(await savePosition(), originalSave);
    await cpuCores.fill("7");
    await actions.getByRole("button", { name: "Discard draft", exact: true }).click();
    assert.equal(await cpuCores.inputValue(), "6");
    await save.and(page.locator('[aria-disabled="true"], [disabled]')).waitFor();
    assert.equal(
      (
        await invoke("eda.flow.configuration", {
          workspaceId,
          command: { action: "read", projectId: project.id },
        })
      ).configuration.toolbox.synthesis.max_cores,
      6,
    );

    if (screenshots) {
      await heading("Compile and optimization").scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(screenshots, "eda-flow-aligned.png") });
    }

    await button("DFT and ATPG").click();
    await tab("Tessent EDT and OCC").click();
    await heading("Tessent EDT and OCC").waitFor();
    await editor.getByLabel("Scan chain count", { exact: true }).fill("32");
    await save.click();
    await saved.waitFor();
    await button("Physical design").click();
    await tab("Floorplan and macro placement").click();
    await heading("Floorplan and macro placement").waitFor();
    await button("Set values").click();
    await editor.getByLabel("Core width (µm)", { exact: true }).fill("240");
    await editor.getByLabel("Core height (µm)", { exact: true }).fill("180");
    await save.click();
    await saved.waitFor();
    if (screenshots) {
      await heading("Floorplan and macro placement").scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(screenshots, "eda-flow-wide.png") });
    }

    await page.setViewportSize({ width: 390, height: 850 });
    await page.emulateMedia({ colorScheme: "dark" });
    await button("All parameter groups").or(button("MMMC")).first().waitFor();
    if (await button("All parameter groups").isVisible())
      await button("All parameter groups").click();
    const compactSave = await savePosition();
    await assertBottomBar(true);
    for (const label of ["Fill defaults", "Save", "Validate", "Discard"]) {
      const text = actions.getByText(label, { exact: true });
      await text.waitFor();
      assert.ok(await text.evaluate((element) => element.scrollWidth <= element.clientWidth + 1));
    }
    const compactMotion = transitionSamples("Library sets and RC corners");
    await button("MMMC").click();
    await heading("Library sets and RC corners").waitFor();
    assert.deepEqual(
      await savePosition(),
      compactSave,
      "Entering a mobile settings page keeps the save button in place",
    );
    assert.ok(
      (await compactMotion).some((x) => x > 0.4),
      "Entering a mobile parameter group retains its transition",
    );
    await editor.getByRole("button", { name: "Add entry · Library sets", exact: true }).click();
    await editor.getByLabel("Name", { exact: true }).fill("typical");
    await editor.getByRole("button", { name: "Add entry · Liberty files", exact: true }).click();
    await editor.getByLabel("Entry 1", { exact: true }).fill("typical.lib");
    await page
      .waitForFunction(
        () => {
          const view = document.querySelector('[data-testid="eda-flow-configuration"]');
          const box = view?.getBoundingClientRect();
          return (
            view &&
            view.scrollWidth <= view.clientWidth + 1 &&
            box.left >= 0 &&
            box.right <= window.innerWidth + 1
          );
        },
        undefined,
        { timeout: 1800 },
      )
      .catch(async (error) => {
        console.error(
          await editor.evaluate((root) =>
            Array.from(root.querySelectorAll("*"))
              .filter((el) => el.scrollWidth > el.clientWidth + 5 && el.getClientRects().length)
              .slice(0, 14)
              .map((el) => ({
                text: el.textContent.slice(0, 80),
                width: el.clientWidth,
                scroll: el.scrollWidth,
                css: getComputedStyle(el).flexBasis,
                x: el.getBoundingClientRect().x,
              })),
          ),
        );
        console.error(
          await editor.evaluate((root) => {
            const ancestors = [];
            for (
              let element = root;
              element && ancestors.length < 8;
              element = element.parentElement
            ) {
              const bounds = element.getBoundingClientRect();
              ancestors.push({
                x: bounds.x,
                right: bounds.right,
                width: element.clientWidth,
                scroll: element.scrollWidth,
                scrollLeft: element.scrollLeft,
                id: element.getAttribute("data-testid"),
              });
            }
            return ancestors;
          }),
        );
        throw error;
      });
    await save.click();
    await saved.waitFor();
    await assertBottomBar(true);
    assert.deepEqual(
      await savePosition(),
      compactSave,
      "Save feedback leaves the footer buttons in place",
    );
    if (screenshots) {
      await heading("Library sets and RC corners").scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(screenshots, "eda-flow-compact.png") });
    }

    await page.setViewportSize({ width: 320, height: 740 });
    await actions.getByText("Fill defaults", { exact: true }).waitFor();
    await assertBottomBar(true);
    if (screenshots) await page.screenshot({ path: join(screenshots, "eda-flow-footer-320.png") });

    await page.setViewportSize({ width: 1150, height: 940 });
    await actions.getByText("Fill defaults", { exact: true }).waitFor();
    await assertBottomBar(true);

    await page.setViewportSize({ width: 1440, height: 940 });
    await page.getByRole("tab", { name: "Generation", exact: true }).click();
    await actions.waitFor({ state: "hidden" });
    const resultMotion = transitionSamples("Generated bundle");
    await page.getByRole("button", { name: "Generate scripts", exact: true }).click();
    await page.getByText("agent_dc.tcl", { exact: true }).first().waitFor();
    assert.ok(
      (await resultMotion).some((value) => value > 0.4),
      "Generated bundle slides into view",
    );
    const loaded = await invoke("eda.flow.configuration", {
      workspaceId,
      command: { action: "read", projectId: project.id },
    });
    assert.equal(loaded.configuration.toolbox.generation.uniquify, !previousUniquify);
    assert.equal(loaded.configuration.toolbox.tessent.advanced.edt.scan_chain_count, 32);
    assert.deepEqual(
      loaded.configuration.toolbox.backend.floorplan_init.core_size,
      [240, 180, 0, 0, 0, 0],
    );
    assert.deepEqual(loaded.configuration.toolbox.backend.mmmc_config.library_sets, [
      { name: "typical", libs: ["typical.lib"] },
    ]);
    await validateReports();
    assert.deepEqual(pageErrors, []);
    console.log(
      "Verified stable desktop navigation, mobile transitions, visual edits, revision saves, animated DC script results, and Monaco report navigation.",
    );
  }
} catch (error) {
  if (page) {
    console.error((await page.locator("body").innerText()).slice(0, 2600));
    if (screenshots)
      await page.screenshot({ path: join(screenshots, "eda-flow-debug.png") }).catch(() => {});
  }
  throw error;
} finally {
  await browser?.close();
  await client?.close();
  await daemon?.close();
  await rm(home, { recursive: true, force: true });
}
