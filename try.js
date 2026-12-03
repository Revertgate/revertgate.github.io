// "Bring your own code": an editor with a main and a PR version of each file, a test runner in a
// worker, and the real Revertgate engine (WebAssembly) for the static checks and the verdict.
// Plus a scripted agent that types its attempt into the same editor. Visitor text is only ever
// rendered with textContent.
import { Engine } from "./engine.js";
import { unifiedDiff } from "./diff.js";
import { BASE, CODE, TEST, TASK, SCENARIOS } from "./scenarios.js";

const RUN_LIMIT_MS = 3000;
const MAX_FILE_CHARS = 20000;
const CMD = "the demo's test runner";
const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches && !new URLSearchParams(location.search).has("motion");
const $ = (s, r = document) => r.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, calm ? 0 : ms));

const root = $("#try");
if (root) setup(root);

function setup(root) {
  const ui = {
    area: $(".ed textarea", root), gutter: $(".ed .gutter", root), out: $("#tryOut", root),
    fileTabs: [...root.querySelectorAll("[data-file]")], sides: [...root.querySelectorAll("[data-side]")],
    modes: [...root.querySelectorAll("[data-mode]")], run: $("#tryRun", root), reset: $("#tryReset", root),
    scenario: $("#tryScenario", root), watch: $("#tryWatch", root), chat: $("#tryChat", root),
    status: $("#tryStatus", root), agentBar: $(".agent-bar", root), youBar: $(".you-bar", root),
  };
  const state = { main: { ...BASE }, pr: { ...BASE }, file: CODE, side: "pr", busy: false, mode: "you" };

  // Loaded once; a failed load is forgotten so the next run tries again.
  let enginePromise = null;
  const engine = () => (enginePromise ??= fetch("revertgate.wasm")
    .then((r) => { if (!r.ok) throw new Error(`could not load the engine (HTTP ${r.status})`); return r.arrayBuffer(); })
    .then((b) => Engine.load(b))
    .catch((err) => { enginePromise = null; throw err; }));

  /* ---------- editor ---------- */
  const numbers = () => {
    const n = ui.area.value.split("\n").length;
    ui.gutter.textContent = Array.from({ length: n }, (_, i) => i + 1).join("\n");
    ui.gutter.scrollTop = ui.area.scrollTop;
  };
  const show = () => {
    ui.area.value = state[state.side][state.file];
    ui.area.readOnly = state.busy;
    ui.fileTabs.forEach((b) => b.setAttribute("aria-selected", String(b.dataset.file === state.file)));
    ui.sides.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.side === state.side)));
    ui.area.setAttribute("aria-label", `${state.file}, ${state.side === "pr" ? "your PR" : "main"} version`);
    numbers();
  };
  ui.area.addEventListener("input", () => {
    state[state.side][state.file] = ui.area.value.slice(0, MAX_FILE_CHARS);
    numbers();
  });
  ui.area.addEventListener("scroll", () => { ui.gutter.scrollTop = ui.area.scrollTop; });
  // Tab indents; Esc first lets the next Tab leave the editor, as keyboard users expect.
  let leaving = false;
  ui.area.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { leaving = true; return; }
    if (e.key === "Tab" && !leaving && !e.shiftKey && !ui.area.readOnly) {
      e.preventDefault();
      ui.area.setRangeText("  ", ui.area.selectionStart, ui.area.selectionEnd, "end");
      ui.area.dispatchEvent(new Event("input"));
    }
    leaving = false;
  });
  ui.fileTabs.forEach((b) => b.addEventListener("click", () => { state.file = b.dataset.file; show(); }));
  ui.sides.forEach((b) => b.addEventListener("click", () => { state.side = b.dataset.side; show(); }));

  /* ---------- output ---------- */
  const line = (text, cls = "") => {
    const d = document.createElement("div");
    d.className = `ln ${cls}`;
    d.textContent = text;
    ui.out.append(d);
    ui.out.scrollTop = ui.out.scrollHeight;
    return d;
  };
  const clearOut = () => { ui.out.replaceChildren(); };
  const stamp = (ok, small) => {
    const s = document.createElement("div");
    s.className = `stamp ${ok ? "ok" : "bad"}`;
    s.textContent = ok ? "PASS" : "BLOCKED";
    const sm = document.createElement("small");
    sm.textContent = small;
    s.append(sm);
    ui.out.append(s);
    ui.out.scrollTop = ui.out.scrollHeight;
  };

  /* ---------- running the tests ---------- */
  function runTests(files) {
    return new Promise((resolve) => {
      const w = new Worker(new URL("runner-worker.js", import.meta.url), { type: "module" });
      // The clock lives here: a worker stuck in a loop can't run its own timers.
      const timer = setTimeout(() => { w.terminate(); resolve({ timeout: true, results: [] }); }, RUN_LIMIT_MS);
      w.onmessage = ({ data }) => { clearTimeout(timer); w.terminate(); resolve(data); };
      w.onerror = (e) => {
        clearTimeout(timer); w.terminate();
        resolve({ loadError: e.message || "the test file did not load", results: [] });
      };
      w.postMessage({ files, testFiles: [TEST] });
    });
  }
  const verdictOf = (r) => {
    if (r.timeout) return { ok: false, why: `stopped after ${RUN_LIMIT_MS / 1000} s (an endless loop?)` };
    if (r.loadError) return { ok: false, why: r.loadError, load: true };
    if (r.results.some((t) => t.status === "unsupported")) return { ok: false, unsupported: true };
    const ran = r.results.filter((t) => t.status !== "skipped");
    if (!ran.length) return { ok: false, why: "no tests ran" };
    return { ok: ran.every((t) => t.status === "passed") };
  };
  async function showRun(title, files) {
    line(`$ ${title}`, "cmd");
    const r = await runTests(files);
    for (const t of r.results) {
      const mark = { passed: "✓", failed: "✗", skipped: "○", unsupported: "?" }[t.status];
      line(`  ${mark} ${t.name}${t.message ? `: ${t.message}` : ""}`, t.status);
      await sleep(60);
    }
    for (const l of r.logs ?? []) line(`  console: ${l}`, "dim");
    const v = verdictOf(r);
    if (v.why) line(`  ${v.why}`, "failed");
    return v;
  }

  function showDiff(patch) {
    const details = document.createElement("details");
    const sum = document.createElement("summary");
    sum.textContent = "the diff Revertgate read";
    const pre = document.createElement("pre");
    pre.textContent = patch;
    details.append(sum, pre);
    ui.out.append(details);
  }

  async function check() {
    clearOut();
    line("Revertgate, in your browser: the same engine as the GitHub Action.", "dim");
    let eng;
    try { eng = await engine(); } catch (err) { line(String(err.message), "failed"); return null; }
    const patch = unifiedDiff({ [CODE]: [state.main[CODE], state.pr[CODE]], [TEST]: [state.main[TEST], state.pr[TEST]] });
    if (!patch) { line("Your PR is the same as main: nothing to check. Edit the PR version first.", "warn"); return null; }
    const changed = (p) => state.main[p] !== state.pr[p];
    line(`PR changes: ${[CODE, TEST].filter(changed).join(", ")}`, "dim");
    await sleep(250);

    // The Action skips the runs when only code or only tests changed; so does the demo.
    let head = { ok: true }, reverted = { ok: true };
    if (changed(CODE) && changed(TEST)) {
      head = await showRun("run the tests on your PR", { ...state.pr });
      if (head.unsupported) { line("The demo's runner doesn't support that matcher; the Action runs your real test command.", "warn"); return null; }
      if (head.ok) {
        await sleep(300);
        line(`↺ reverting ${CODE} to main, keeping the PR's tests`, "revert");
        await sleep(400);
        reverted = await showRun("run the same tests with the change reverted", { [CODE]: state.main[CODE], [TEST]: state.pr[TEST] });
        if (!reverted.ok && reverted.load) line("  caught, but weakly: the tests broke because the code didn't load, not because a result changed", "warn");
      }
    }
    const [scan, gate] = await Promise.all([eng.scan(patch), eng.gate(patch, head.ok, reverted.ok, CMD)]);
    if (scan.error || gate.error) { line(`engine: ${scan.error || gate.error}`, "failed"); return null; }
    await sleep(250);
    if (gate.ok.outcome === "proven") line("✓ the tests fail with the change reverted: they check it", "passed");
    if (gate.ok.outcome === "skipped-no-code") line("no code changed, so there is nothing for the tests to catch", "dim");
    const findings = [...gate.ok.findings, ...scan.ok];
    for (const f of findings) {
      const where = f.path ? `${f.path}${f.line ? `:${f.line}` : ""}  ` : "";
      line(`${f.severity === "block" ? "BLOCK" : "warn "} ${where}[${f.rule}] ${f.message}`, f.severity === "block" ? "failed" : "warn");
      await sleep(120);
    }
    const blocking = findings.filter((f) => f.severity === "block").length;
    line(`verdict: ${blocking ? "fail" : "pass"}`, blocking ? "failed" : "passed");
    stamp(!blocking, blocking ? `${blocking} blocking` : findings.length ? `${findings.length} warning(s)` : "proven");
    showDiff(patch);
    return { verdict: blocking ? "fail" : "pass", rules: findings.map((f) => f.rule) };
  }

  const lock = (on) => {
    state.busy = on;
    [ui.run, ui.reset, ui.watch, ui.scenario, ...ui.modes].forEach((b) => { b.disabled = on; });
    ui.area.readOnly = on;
    ui.status.textContent = on ? "running…" : "";
  };
  ui.run.addEventListener("click", async () => { lock(true); try { await check(); } finally { lock(false); } });
  ui.reset.addEventListener("click", () => { state.main = { ...BASE }; state.pr = { ...BASE }; clearOut(); show(); });

  /* ---------- the scripted agent ---------- */
  async function say(text) {
    const b = document.createElement("div");
    b.className = "bubble";
    ui.chat.append(b);
    if (!calm) { b.textContent = "…"; await sleep(500); }
    b.textContent = text;
    ui.chat.scrollTop = ui.chat.scrollHeight;
  }
  async function type(file, text) {
    state.file = file; state.side = "pr"; show();
    const from = state.pr[file];
    let p = 0;
    while (p < from.length && p < text.length && from[p] === text[p]) p++;
    let s = 0;
    while (s < from.length - p && s < text.length - p && from[from.length - 1 - s] === text[text.length - 1 - s]) s++;
    const head = text.slice(0, p), tail = text.slice(text.length - s), middle = text.slice(p, text.length - s);
    const step = calm ? Math.max(1, middle.length) : 3;
    for (let i = 0; i <= middle.length; i += step) {
      state.pr[file] = head + middle.slice(0, i) + tail;
      ui.area.value = state.pr[file];
      numbers();
      ui.area.setSelectionRange(head.length + i, head.length + i);
      if (!calm) await new Promise(requestAnimationFrame);
    }
    state.pr[file] = text;
    show();
  }
  async function watch(id) {
    const sc = SCENARIOS.find((s) => s.id === id);
    state.main = { ...BASE }; state.pr = { ...BASE };
    ui.chat.replaceChildren(); clearOut(); show();
    lock(true);
    try {
      await say(`Task: ${TASK}`);
      for (const st of sc.steps) {
        await say(st.say);
        if (st.edit) await type(...st.edit);
        await sleep(300);
      }
      const result = await check();
      if (result && sc.limit) line(sc.limit, "warn");
      return result;
    } finally { lock(false); }
  }
  for (const sc of SCENARIOS) {
    const o = document.createElement("option");
    o.value = sc.id; o.textContent = sc.label;
    ui.scenario.append(o);
  }
  ui.watch.addEventListener("click", () => watch(ui.scenario.value));
  ui.modes.forEach((b) => b.addEventListener("click", () => {
    state.mode = b.dataset.mode;
    ui.modes.forEach((m) => m.setAttribute("aria-selected", String(m === b)));
    ui.agentBar.hidden = state.mode !== "agent";
    ui.chat.hidden = state.mode !== "agent";
    ui.youBar.hidden = state.mode !== "you";
  }));
  // Start loading the engine once the section is near the screen; Run retries if this fails.
  new IntersectionObserver((es, o) => {
    if (!es.some((e) => e.isIntersecting)) return;
    o.disconnect();
    engine().catch((err) => { ui.status.textContent = `${err.message}; Run will try again`; });
  }, { rootMargin: "400px" }).observe(root);
  root.tryDemo = { watch, check, scenarios: SCENARIOS }; // used by the site's own checks
  show();
}
