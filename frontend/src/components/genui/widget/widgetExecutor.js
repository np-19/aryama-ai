"use strict";
function isObj(x) { return x != null && typeof x === "object" && !Array.isArray(x); }
var buttonCallbacks = [];
var UI = {
  card: function (a, b, c) {
    if (isObj(a)) return { type: "card", title: String(a.title || ""), subtitle: a.subtitle ? String(a.subtitle) : "", children: Array.isArray(a.children) ? a.children : [] };
    if (Array.isArray(a)) return { type: "card", title: "", subtitle: "", children: a };
    return { type: "card", title: String(a || ""), subtitle: c ? String(c) : "", children: Array.isArray(b) ? b : [] };
  },
  row: function (a, b) {
    if (isObj(a)) return { type: "row", gap: Number(a.gap) || 12, children: Array.isArray(a.children) ? a.children : [] };
    return { type: "row", gap: Number(b) || 12, children: Array.isArray(a) ? a : [] };
  },
  grid: function (a, b) {
    if (isObj(a)) return { type: "grid", cols: Math.max(1, Math.min(4, Number(a.cols || a.columns) || 2)), children: Array.isArray(a.children) ? a.children : [] };
    if (Array.isArray(a)) return { type: "grid", cols: Math.min(4, Math.max(1, a.length)), children: a };
    return { type: "grid", cols: Math.max(1, Math.min(4, Number(a) || 2)), children: Array.isArray(b) ? b : [] };
  },
  title: function (t) { return { type: "title", text: String(isObj(t) ? (t.text || t.title || "") : (t == null ? "" : t)) }; },
  text: function (t, icon) { icon = isObj(t) ? t.icon : icon; return { type: "text", text: String(isObj(t) ? (t.text || t.content || "") : (t == null ? "" : t)), icon: typeof icon === "string" ? icon : undefined }; },
  caption: function (t) { return { type: "caption", text: String(isObj(t) ? (t.text || "") : (t == null ? "" : t)) }; },
  sequence: function (label, values, index, checkpoint) {
    return { type: "sequence", label: String(label == null ? "" : label), values: Array.isArray(values) ? values.map(String) : [], index: index, checkpoint: checkpoint };
  },
  metric: function (a, b, c) {
    if (isObj(a)) return { type: "metric", label: String(a.label || ""), value: String(a.value == null ? "" : a.value), detail: a.detail != null ? String(a.detail) : "" };
    return { type: "metric", label: String(a == null ? "" : a), value: String(b == null ? "" : b), detail: c != null ? String(c) : "" };
  },
  badge: function (a, b) {
    if (isObj(a)) return { type: "badge", label: String(a.label || a.text || ""), tone: a.tone ? String(a.tone) : "neutral" };
    return { type: "badge", label: String(a == null ? "" : a), tone: b ? String(b) : "neutral" };
  },
  callout: function (a, b, c) {
    if (isObj(a)) return { type: "callout", tone: String(a.tone || "info"), title: String(a.title || ""), body: String(a.body || a.text || "") };
    return { type: "callout", tone: String(a || "info"), title: String(b || ""), body: String(c || "") };
  },
  divider: function () { return { type: "divider" }; },
  spacer: function (size) { return { type: "spacer", size: Number(isObj(size) ? size.size : size) || 8 }; },
  table: function (a, b) {
    var headers = isObj(a) ? a.headers : a;
    var rows = isObj(a) ? a.rows : b;
    return { type: "table", headers: Array.isArray(headers) ? headers.map(String) : [], rows: Array.isArray(rows) ? rows.map(function (r) { return Array.isArray(r) ? r.map(function (c) { return c == null ? "" : String(c); }) : []; }) : [] };
  },
  slider: function (a, b, c, d, e, f) {
    if (isObj(a)) return { type: "slider", key: String(a.key || a.name || "value"), label: String(a.label || a.key || ""), min: Number(a.min != null ? a.min : 0), max: Number(a.max != null ? a.max : 100), step: a.step != null ? Number(a.step) : 1, unit: a.unit != null ? String(a.unit) : "" };
    return { type: "slider", key: String(a), label: String(b || a), min: Number(c), max: Number(d), step: e != null ? Number(e) : 1, unit: f != null ? String(f) : "" };
  },
  toggle: function (a, b) {
    if (isObj(a)) return { type: "toggle", key: String(a.key || a.name || "flag"), label: String(a.label || a.key || "") };
    return { type: "toggle", key: String(a), label: String(b || a) };
  },
  checkbox: function (a, b) { return UI.toggle(a, b); },
  segmented: function (a, b, c) {
    var key = isObj(a) ? a.key : a;
    var options = isObj(a) ? a.options : b;
    var label = isObj(a) ? a.label : c;
    return { type: "segmented", key: String(key), label: label ? String(label) : "", options: Array.isArray(options) ? options.map(function (o) { return isObj(o) ? { value: String(o.value), label: String(o.label || o.value) } : { value: String(o), label: String(o) }; }) : [] };
  },
  stepper: function (a, b, c, d, e) {
    if (isObj(a)) return { type: "stepper", key: String(a.key || a.name || "count"), label: String(a.label || a.key || ""), min: a.min != null ? Number(a.min) : 0, max: a.max != null ? Number(a.max) : 20, step: a.step != null ? Number(a.step) : 1 };
    return { type: "stepper", key: String(a), label: String(b || a), min: c != null ? Number(c) : 0, max: d != null ? Number(d) : 20, step: e != null ? Number(e) : 1 };
  },
  button: function (a, b, c, d) {
    var isConfig = isObj(a);
    var label = String((isConfig ? a.label : a) || "Action");
    var action = isConfig ? (a.onClick !== undefined ? a.onClick : (a.handler !== undefined ? a.handler : (a.action !== undefined ? a.action : (a.patch !== undefined ? a.patch : a.state)))) : b;
    var tone = String((isConfig ? a.tone : c) || "default");
    var icon = isConfig ? a.icon : d;
    if (typeof icon !== "string") icon = undefined;
    if (typeof action === "function") {
      var callbackIndex = buttonCallbacks.push({ label: label, run: action }) - 1;
      return { type: "button", label: label, callbackIndex: callbackIndex, tone: tone, icon: icon };
    }
    if (isObj(action)) {
      return { type: "button", label: label, patch: action, tone: tone, icon: icon };
    }
    return { type: "button", label: label, action: String(action || "reset"), tone: tone, icon: icon };
  },
  svg: function (a, b, c) {
    if (isObj(a)) {
      var vb = a.viewBox || ("0 0 " + (Number(a.width) || 640) + " " + (Number(a.height) || 260));
      return { type: "svg", viewBox: vb, markup: String(a.markup || a.content || a.svg || "") };
    }
    if (typeof a === "string" && b === undefined) return { type: "svg", markup: a };
    if (typeof a === "string" && typeof b === "string") return { type: "svg", viewBox: a, markup: b };
    var w = Number(a) || 640, h = Number(b) || 260;
    return { type: "svg", viewBox: "0 0 " + w + " " + h, markup: String(c || "") };
  },
  chart: function (a, b, c, d, e) {
    if (isObj(a)) return { type: "chart", kind: String(a.kind || a.type || "bar"), labels: a.labels || [], seriesNames: a.seriesNames || [], values: a.values || [], unit: a.unit || "" };
    return { type: "chart", kind: String(a || "bar"), labels: b || [], seriesNames: c || [], values: d || [], unit: e || "" };
  },
  echarts: function (option, height) { return { type: "echarts", option: option || {}, height: Number(height) || 280 }; },
  input: function (a, b, c) {
    if (isObj(a)) return { type: "input", key: String(a.key || a.name || "text"), label: String(a.label || a.key || ""), placeholder: a.placeholder != null ? String(a.placeholder) : "" };
    return { type: "input", key: String(a), label: String(b || a), placeholder: c != null ? String(c) : "" };
  },
  select: function (a, b, c) {
    var key = isObj(a) ? a.key : a;
    var label = isObj(a) ? a.label : b;
    var options = isObj(a) ? a.options : c;
    return { type: "select", key: String(key), label: String(label || key), options: Array.isArray(options) ? options.map(function (o) { return isObj(o) ? { value: String(o.value), label: String(o.label || o.value) } : { value: String(o), label: String(o) }; }) : [] };
  },
  tabs: function (tabs) {
    var list = Array.isArray(tabs) ? tabs : [];
    return { type: "tabs", tabs: list.map(function (t, i) {
      if (Array.isArray(t)) return { label: String(t[0] || ("Tab " + (i + 1))), children: Array.isArray(t[1]) ? t[1] : [] };
      if (isObj(t)) return { label: String(t.label || ("Tab " + (i + 1))), children: Array.isArray(t.children) ? t.children : [] };
      return { label: "Tab " + (i + 1), children: [] };
    }) };
  },
  code: function (a, b, c) {
    if (isObj(a)) return { type: "code", language: String(a.language || a.lang || "text"), content: String(a.content || a.code || ""), title: a.title ? String(a.title) : undefined };
    return { type: "code", language: String(a || "text"), content: String(b || ""), title: c ? String(c) : undefined };
  },
  diff: function (a, b, c, d) {
    if (Array.isArray(a)) return UI.patch(a, b);
    if (isObj(a) && Array.isArray(a.files)) return UI.patch(a);
    if (isObj(a)) return { type: "diff", before: String(a.before || ""), after: String(a.after || ""), beforeLabel: a.beforeLabel ? String(a.beforeLabel) : undefined, afterLabel: a.afterLabel ? String(a.afterLabel) : undefined };
    return { type: "diff", before: String(a || ""), after: String(b || ""), beforeLabel: c ? String(c) : undefined, afterLabel: d ? String(d) : undefined };
  },
  patch: function (a, b) {
    var rawFiles = Array.isArray(a) ? a : (isObj(a) && Array.isArray(a.files) ? a.files : []);
    var title = Array.isArray(a) ? (b ? String(b) : undefined) : (isObj(a) && a.title ? String(a.title) : undefined);
    return {
      type: "patch",
      title: title,
      files: rawFiles.map(function (f) {
        return isObj(f) ? { path: String(f.path || "file.txt"), before: String(f.before || ""), after: String(f.after || ""), status: f.status ? String(f.status) : undefined } : { path: "file.txt", before: "", after: String(f || "") };
      })
    };
  },
  math: function (a, b, c) {
    if (isObj(a)) return { type: "math", expression: String(a.expression || a.tex || ""), label: a.label ? String(a.label) : undefined, display: a.display !== false };
    return { type: "math", expression: String(a || ""), label: b ? String(b) : undefined, display: c !== false };
  },
  formula: function (a, b, c) { return UI.math(a, b, c); },
  timeline: function (items) {
    var list = Array.isArray(items) ? items : [];
    return { type: "timeline", items: list.map(function (it) {
      if (Array.isArray(it)) return { title: String(it[0] || ""), detail: it[1] ? String(it[1]) : undefined, time: it[2] ? String(it[2]) : undefined, status: it[3] ? String(it[3]) : "done" };
      if (isObj(it)) return { title: String(it.title || ""), detail: it.detail ? String(it.detail) : undefined, time: it.time ? String(it.time) : undefined, status: it.status ? String(it.status) : "done" };
      return { title: String(it || "") };
    }) };
  },
  progress: function (a, b, c, d, e) {
    if (isObj(a)) return { type: "progress", label: String(a.label || ""), value: Number(a.value) || 0, max: a.max != null ? Number(a.max) : 100, detail: a.detail ? String(a.detail) : undefined, tone: a.tone ? String(a.tone) : "accent" };
    return { type: "progress", label: String(a || ""), value: Number(b) || 0, max: c != null ? Number(c) : 100, detail: d ? String(d) : undefined, tone: e ? String(e) : "accent" };
  },
  bars: function (items, unit, max) {
    var list = Array.isArray(items) ? items : [];
    return { type: "bars", unit: unit ? String(unit) : undefined, max: max != null ? Number(max) : undefined, items: list.map(function (it) {
      if (Array.isArray(it)) return { label: String(it[0] || ""), value: Number(it[1]) || 0, detail: it[2] ? String(it[2]) : undefined, tone: it[3] ? String(it[3]) : undefined };
      if (isObj(it)) return { label: String(it.label || ""), value: Number(it.value) || 0, detail: it.detail ? String(it.detail) : undefined, tone: it.tone ? String(it.tone) : undefined };
      return { label: String(it || ""), value: 0 };
    }) };
  },
  barList: function (items, unit, max) { return UI.bars(items, unit, max); },
  accordion: function (items, allowMultiple) {
    var list = Array.isArray(items) ? items : [];
    return { type: "accordion", allowMultiple: allowMultiple !== false, items: list.map(function (it) {
      if (Array.isArray(it)) return { title: String(it[0] || ""), body: String(it[1] || ""), badge: it[2] ? String(it[2]) : undefined };
      if (isObj(it)) return { title: String(it.title || ""), body: String(it.body || ""), badge: it.badge ? String(it.badge) : undefined };
      return { title: String(it || ""), body: "" };
    }) };
  },
  tree: function (data, title) {
    if (isObj(data) && !Array.isArray(data) && data.data !== undefined && title === undefined && Object.keys(data).length <= 2) {
      return { type: "tree", data: data.data, title: data.title ? String(data.title) : undefined };
    }
    return { type: "tree", data: data, title: title ? String(title) : undefined };
  },
  player: function (a, b, c, d, e, f) {
    if (isObj(a)) return { type: "player", key: String(a.key || "step"), min: a.min != null ? Number(a.min) : 0, max: Number(a.max) || 0, step: a.step != null ? Number(a.step) : 1, label: a.label ? String(a.label) : undefined, intervalMs: a.intervalMs != null ? Number(a.intervalMs) : undefined };
    return { type: "player", key: String(a || "step"), max: Number(b) || 0, label: c ? String(c) : undefined, intervalMs: d != null ? Number(d) : undefined, min: e != null ? Number(e) : 0, step: f != null ? Number(f) : 1 };
  },
  files: function (a, b) {
    var rawFiles = Array.isArray(a) ? a : (isObj(a) && Array.isArray(a.files) ? a.files : []);
    var title = Array.isArray(a) ? (b ? String(b) : undefined) : (isObj(a) && a.title ? String(a.title) : undefined);
    var defaultFile = isObj(a) && !Array.isArray(a) && a.defaultFile ? String(a.defaultFile) : undefined;
    return {
      type: "files",
      title: title,
      defaultFile: defaultFile,
      files: rawFiles.map(function (f) {
        return isObj(f) ? { path: String(f.path || "untitled.txt"), content: String(f.content || ""), lang: f.lang ? String(f.lang) : (f.language ? String(f.language) : undefined), size: f.size ? String(f.size) : undefined } : { path: "untitled.txt", content: String(f || "") };
      })
    };
  },
  folderTree: function (a, b, c) {
    if (isObj(a) && !Array.isArray(a) && a.entries !== undefined) {
      return { type: "folderTree", entries: a.entries, rootName: a.rootName ? String(a.rootName) : undefined, title: a.title ? String(a.title) : undefined };
    }
    return { type: "folderTree", entries: a, rootName: b ? String(b) : undefined, title: c ? String(c) : undefined };
  }
};
function normalizeSource(src) {
  return String(src || "")
    .replace(/^\s*export\s+default\s+/gm, "const __defaultExport = ")
    .replace(/^\s*export\s+(const|let|var|function)\s+/gm, "$1 ");
}
var cache = Object.create(null);
function compileWidget(source) {
  if (cache[source]) return cache[source];
  var body = normalizeSource(source) + "\n;return {" +
    " state: typeof state !== 'undefined' ? state : (typeof initialState !== 'undefined' ? initialState : (typeof __defaultExport === 'object' && __defaultExport && __defaultExport.state ? __defaultExport.state : {}))," +
    " render: typeof render === 'function' ? render : (typeof __defaultExport === 'function' ? __defaultExport : (typeof __defaultExport === 'object' && __defaultExport && typeof __defaultExport.render === 'function' ? __defaultExport.render : null))," +
    " onAction: typeof onAction === 'function' ? onAction : (typeof handleAction === 'function' ? handleAction : (typeof onClick === 'function' ? onClick : (typeof __defaultExport === 'object' && __defaultExport ? (__defaultExport.onAction || __defaultExport.handleAction || __defaultExport.onClick || null) : null)))" +
    " };";
  var factory = new Function("Math", body);
  var mod = factory(Math);
  if (!mod || typeof mod.render !== "function") {
    throw new Error("Widget must define a render(state, ui) function.");
  }
  mod.initialState = isObj(mod.state) ? JSON.parse(JSON.stringify(mod.state)) : {};
  var keys = Object.keys(cache);
  if (keys.length > 32) delete cache[keys[0]];
  cache[source] = mod;
  return mod;
}
function executeRequest(msg) {
  var mod = compileWidget(msg.source);
  var baseState = JSON.parse(JSON.stringify(mod.initialState || {}));
  var currentState = isObj(msg.state) ? Object.assign({}, baseState, msg.state) : JSON.parse(JSON.stringify(baseState));
  var handled = true;
  buttonCallbacks = [];
  if (isObj(msg.action) && isObj(msg.action.patch)) {
    currentState = Object.assign({}, currentState, msg.action.patch);
    handled = true;
  } else if (isObj(msg.action) && typeof msg.action.callbackIndex === "number") {
    const draft = Object.assign({}, currentState);
    if (isObj(mod.state)) Object.assign(mod.state, currentState);
    mod.render(draft, UI);
    var callback = buttonCallbacks[msg.action.callbackIndex];
    if (!callback || (callback.label !== msg.action.label && typeof callback.run !== "function")) {
      throw new Error("Widget button is no longer available.");
    }
    const before = JSON.stringify(draft);
    const beforeModState = isObj(mod.state) ? JSON.stringify(mod.state) : null;
    var updated = callback.run(draft);
    if (isObj(updated)) currentState = updated;
    else if (JSON.stringify(draft) !== before) currentState = draft;
    else if (isObj(mod.state) && JSON.stringify(mod.state) !== beforeModState) currentState = Object.assign({}, draft, mod.state);
    buttonCallbacks = [];
    handled = true;
  } else if (typeof msg.action === "string" && msg.action) {
    const draft = Object.assign({}, currentState);
    if (isObj(mod.state)) Object.assign(mod.state, currentState);
    const before = JSON.stringify(draft);
    const beforeModState = isObj(mod.state) ? JSON.stringify(mod.state) : null;
    if (typeof mod.onAction === "function") {
      var next = mod.onAction(msg.action, draft, JSON.parse(JSON.stringify(baseState)));
      if (isObj(next)) { currentState = next; handled = true; }
      else if (JSON.stringify(draft) !== before) { currentState = draft; handled = true; }
      else if (isObj(mod.state) && JSON.stringify(mod.state) !== beforeModState) { currentState = Object.assign({}, draft, mod.state); handled = true; }
      else if (msg.action.toLowerCase() === "reset") { currentState = JSON.parse(JSON.stringify(baseState)); handled = true; }
      else { handled = true; }
    } else if (msg.action.toLowerCase() === "reset") {
      currentState = JSON.parse(JSON.stringify(baseState));
      handled = true;
    } else {
      handled = false;
    }
  }
  var tree = mod.render(currentState, UI);
  return { ok: true, state: currentState, initialState: baseState, tree: tree, handled: handled };
}

// The iframe fallback and test harness call executeRequest directly.
if (typeof document === 'undefined' && typeof self !== 'undefined') {
  self.onmessage = function (ev) {
    var msg = ev.data;
    if (!msg || !msg.reqId) return;
    try {
      var out = executeRequest(msg);
      self.postMessage({ reqId: msg.reqId, ok: true, state: out.state, initialState: out.initialState, tree: out.tree, handled: out.handled });
    } catch (err) {
      self.postMessage({ reqId: msg.reqId, ok: false, error: err && err.message ? String(err.message) : String(err) });
    }
  };
}
