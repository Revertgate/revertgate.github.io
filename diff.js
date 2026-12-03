// A unified diff in git's format, made in the browser from two versions of each file, so the
// engine reads the same thing `git diff` would give it. Myers' algorithm, three lines of context.

const CONTEXT = 3;

/** Lines of a text, with CRLF and CR made LF. A final newline does not make an empty line. */
export function lines(text) {
  const t = text.replace(/\r\n?/g, "\n");
  if (t === "") return [];
  const parts = t.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

/** The edit script from `a` to `b`: a list of ["=", line] | ["-", line] | ["+", line]. */
export function editScript(a, b) {
  const n = a.length, m = b.length, max = n + m;
  const v = new Map([[1, 0]]);
  const trace = [];
  outer: for (let d = 0; d <= max; d++) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1));
      let x = down ? v.get(k + 1) ?? 0 : (v.get(k - 1) ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v.set(k, x);
      if (x >= n && y >= m) break outer;
    }
  }
  // Walk back through the saved frontiers to recover the path.
  const out = [];
  let x = n, y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const vd = trace[d], k = x - y;
    const down = k === -d || (k !== d && (vd.get(k - 1) ?? -1) < (vd.get(k + 1) ?? -1));
    const pk = down ? k + 1 : k - 1;
    const px = vd.get(pk) ?? 0, py = px - pk;
    while (x > px && y > py) { out.push(["=", a[x - 1]]); x--; y--; }
    if (d > 0) {
      if (down) { out.push(["+", b[y - 1]]); y--; } else { out.push(["-", a[x - 1]]); x--; }
    }
  }
  return out.reverse();
}

/** Group an edit script into hunks with up to CONTEXT lines around each change. */
function hunks(script) {
  const changes = script.map((op, i) => (op[0] === "=" ? -1 : i)).filter((i) => i >= 0);
  if (!changes.length) return [];
  const groups = [];
  let start = Math.max(0, changes[0] - CONTEXT), end = Math.min(script.length, changes[0] + CONTEXT + 1);
  for (const i of changes.slice(1)) {
    if (i - CONTEXT <= end) end = Math.min(script.length, i + CONTEXT + 1);
    else { groups.push([start, end]); start = i - CONTEXT; end = Math.min(script.length, i + CONTEXT + 1); }
  }
  groups.push([start, end]);
  // Line numbers where each group starts, on each side.
  return groups.map(([s, e]) => {
    let oldLine = 1, newLine = 1;
    for (let i = 0; i < s; i++) {
      if (script[i][0] !== "+") oldLine++;
      if (script[i][0] !== "-") newLine++;
    }
    return { ops: script.slice(s, e), oldLine, newLine };
  });
}

function range(start, count) {
  // git writes an empty side as `0,0` and a one-line side without the count.
  if (count === 0) return `${start - 1},0`;
  return count === 1 ? `${start}` : `${start},${count}`;
}

/** The unified diff of one file; "" when both versions are the same. */
export function fileDiff(path, before, after) {
  const a = before == null ? [] : lines(before);
  const b = after == null ? [] : lines(after);
  const hs = hunks(editScript(a, b));
  if (!hs.length && before != null && after != null) return "";
  let out = `diff --git a/${path} b/${path}\n`;
  if (before == null) out += "new file mode 100644\n";
  if (after == null) out += "deleted file mode 100644\n";
  out += `--- ${before == null ? "/dev/null" : `a/${path}`}\n`;
  out += `+++ ${after == null ? "/dev/null" : `b/${path}`}\n`;
  for (const h of hs) {
    const oldCount = h.ops.filter((o) => o[0] !== "+").length;
    const newCount = h.ops.filter((o) => o[0] !== "-").length;
    out += `@@ -${range(h.oldLine, oldCount)} +${range(h.newLine, newCount)} @@\n`;
    for (const [op, text] of h.ops) out += `${op === "=" ? " " : op}${text}\n`;
  }
  return out;
}

/** The diff of every file: `files` maps a path to [before, after] (null for absent). */
export function unifiedDiff(files) {
  return Object.entries(files).map(([p, [before, after]]) => fileDiff(p, before, after)).join("");
}
