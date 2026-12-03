// Runs the visitor's own JavaScript tests, in a worker the page throws away after each run (and
// kills if it runs too long). Files are loaded as real ES modules from blob URLs, so `import` and
// `export` work. This is the visitor's code in the visitor's browser; the page sends nothing.
// The common ways to make requests are removed before their code runs, as a courtesy, not a wall.

const PER_TEST_MS = 1000;
const MAX_TESTS = 200;
const MAX_LOG_LINES = 50;

for (const name of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "indexedDB", "caches"]) {
  try { Object.defineProperty(self, name, { value: undefined, configurable: false }); } catch { /* not present */ }
}

/** Resolve `./x` against `from` inside the visitor's files; null for anything outside them. */
function resolve(spec, from, files) {
  if (!spec.startsWith("./") && !spec.startsWith("../")) return null;
  const parts = from.split("/").slice(0, -1);
  for (const p of spec.split("/")) {
    if (p === "..") parts.pop();
    else if (p !== ".") parts.push(p);
  }
  const path = parts.join("/");
  for (const cand of [path, `${path}.js`, `${path}/index.js`]) if (cand in files) return cand;
  return null;
}

/** Blob URLs for every file, imports rewritten to point at each other. */
function link(files) {
  const urls = {};
  const visiting = new Set();
  const build = (path) => {
    if (urls[path]) return urls[path];
    if (visiting.has(path)) throw new Error(`${path} imports itself in a loop, which the demo can't load`);
    visiting.add(path);
    const code = files[path].replace(
      /(\bfrom\s*|\bimport\s*\(?\s*)(['"])([^'"]+)\2/g,
      (m, head, q, spec) => {
        const target = resolve(spec, path, files);
        if (target) return `${head}${q}${build(target)}${q}`;
        if (spec.startsWith(".")) throw new Error(`${path} imports ${spec}, which is not one of the demo's files`);
        return m;
      },
    );
    urls[path] = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    visiting.delete(path);
    return urls[path];
  };
  Object.keys(files).forEach(build);
  return urls;
}

/* ---------------- A small Jest-like API ---------------- */

const tests = [];
const prefix = [];
const hooks = { before: [], after: [] };

function define(name, fn, mode) {
  if (tests.length >= MAX_TESTS) throw new Error(`more than ${MAX_TESTS} tests`);
  tests.push({ name: [...prefix, String(name)].join(" › "), fn, mode });
}
const test = (name, fn) => define(name, fn, "run");
test.skip = (name, fn) => define(name, fn, "skip");
test.todo = (name) => define(name, null, "skip");
test.only = (name, fn) => define(name, fn, "only");
test.each = () => { throw new Error("test.each is not supported in the demo; write the cases out"); };
const describe = (name, fn) => { prefix.push(String(name)); try { fn(); } finally { prefix.pop(); } };
describe.skip = (name, fn) => {
  const before = tests.length;
  describe(name, fn);
  for (let i = before; i < tests.length; i++) tests[i].mode = "skip";
};
describe.only = describe;

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => deepEqual(a[k], b[k]));
}
function matches(actual, expected) {
  if (typeof expected !== "object" || !expected) return Object.is(actual, expected);
  return typeof actual === "object" && actual !== null && Object.keys(expected).every((k) => matches(actual[k], expected[k]));
}
const show = (v) => { try { return typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v) ?? String(v); } catch { return String(v); } };

class Unsupported extends Error {}

function expect(actual) {
  const make = (negate) => {
    const check = (ok, what) => {
      if (ok === negate) throw new Error(`expected ${show(actual)} ${negate ? "not " : ""}${what}`);
    };
    const m = {
      toBe: (e) => check(Object.is(actual, e), `to be ${show(e)}`),
      toEqual: (e) => check(deepEqual(actual, e), `to equal ${show(e)}`),
      toStrictEqual: (e) => check(deepEqual(actual, e), `to strictly equal ${show(e)}`),
      toBeTruthy: () => check(!!actual, "to be truthy"),
      toBeFalsy: () => check(!actual, "to be falsy"),
      toBeNull: () => check(actual === null, "to be null"),
      toBeUndefined: () => check(actual === undefined, "to be undefined"),
      toBeDefined: () => check(actual !== undefined, "to be defined"),
      toBeNaN: () => check(Number.isNaN(actual), "to be NaN"),
      toContain: (e) => check(actual != null && actual.includes(e), `to contain ${show(e)}`),
      toMatch: (e) => check(new RegExp(e).test(actual), `to match ${e}`),
      toHaveLength: (n) => check(actual != null && actual.length === n, `to have length ${n}`),
      toBeGreaterThan: (n) => check(actual > n, `to be greater than ${n}`),
      toBeGreaterThanOrEqual: (n) => check(actual >= n, `to be at least ${n}`),
      toBeLessThan: (n) => check(actual < n, `to be less than ${n}`),
      toBeLessThanOrEqual: (n) => check(actual <= n, `to be at most ${n}`),
      toBeCloseTo: (n, digits = 2) => check(Math.abs(actual - n) < 10 ** -digits / 2, `to be close to ${n}`),
      toMatchObject: (e) => check(matches(actual, e), `to match ${show(e)}`),
      toThrow: (e) => {
        let threw = false, err;
        try { actual(); } catch (x) { threw = true; err = x; }
        const ok = threw && (e === undefined || String(err?.message ?? err).includes(e instanceof RegExp ? "" : e) && (!(e instanceof RegExp) || e.test(err?.message)));
        check(ok, `to throw${e ? ` ${show(String(e))}` : ""}`);
      },
    };
    return new Proxy(m, {
      get(t, k) {
        if (k in t) return t[k];
        if (typeof k === "symbol") return undefined;
        throw new Unsupported(`expect(…).${String(k)} is not supported in the demo`);
      },
    });
  };
  const api = make(false);
  api.not = make(true);
  api.resolves = new Proxy({}, { get: (_, k) => async (...a) => expect(await actual)[k](...a) });
  api.rejects = new Proxy({}, {
    get: (_, k) => async (...a) => {
      try { await actual; } catch (err) { return expect(() => { throw err; })[k](...a); }
      throw new Error("expected the promise to reject");
    },
  });
  return api;
}

const withTimeout = (p, ms, what) => Promise.race([
  p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} did not finish within ${ms} ms`)), ms)),
]);

self.onmessage = async ({ data }) => {
  const { files, testFiles } = data;
  const logs = [];
  const log = (...a) => { if (logs.length < MAX_LOG_LINES) logs.push(a.map((x) => (typeof x === "string" ? x : show(x))).join(" ")); };
  self.console = { log, info: log, warn: log, error: log, debug: log };
  Object.assign(self, {
    test, it: test, describe, expect,
    beforeEach: (fn) => hooks.before.push(fn), afterEach: (fn) => hooks.after.push(fn),
  });
  let loadError = null;
  try {
    const urls = link(files);
    for (const t of testFiles) await import(urls[t]);
  } catch (err) {
    loadError = `${err?.name ?? "Error"}: ${err?.message ?? err}`;
  }
  const focused = tests.some((t) => t.mode === "only");
  const results = [];
  if (!loadError) {
    for (const t of tests) {
      const skipped = t.mode === "skip" || (focused && t.mode !== "only");
      if (skipped) { results.push({ name: t.name, status: "skipped" }); continue; }
      try {
        for (const h of hooks.before) await withTimeout(Promise.resolve(h()), PER_TEST_MS, "beforeEach");
        await withTimeout(Promise.resolve(t.fn()), PER_TEST_MS, "the test");
        for (const h of hooks.after) await withTimeout(Promise.resolve(h()), PER_TEST_MS, "afterEach");
        results.push({ name: t.name, status: "passed" });
      } catch (err) {
        const status = err instanceof Unsupported ? "unsupported" : "failed";
        results.push({ name: t.name, status, message: String(err?.message ?? err).slice(0, 300) });
      }
    }
  }
  self.postMessage({ results, loadError, logs });
};
