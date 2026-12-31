// Keeps the Fitness app and Notion in step. Runs in GitHub Actions; no packages needed.
//   phone -> both:  food, weight and workouts arrive from the iPhone Shortcut in apple.txt (or, before that existed, the Apple Health sync row in Notion)
//   Notion -> app:  the longer food and weight history, and chat takeaways, written to health.json
//   app -> Notion:  days, PBs, blocks and targets, read from fitness.json (this job never writes that file after the first run)
// Both files live in one secret gist, found by file name. First run: creates the gist from what Notion already holds.
// Secrets: GIST_TOKEN (gist scope), NOTION_TOKEN (read, update and insert content; access to the Fitness database).
// This repo's logs are public, so only counts are printed: never names, dates, values or replies.
import { pathToFileURL } from "node:url";

const GH = process.env.GH_API || "https://api.github.com", NO = process.env.NOTION_API || "https://api.notion.com/v1";
const stop = (m) => { throw Object.assign(new Error(m), { safe: true }); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const add = (d, n) => new Date(Date.parse(d + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const isDay = (d) => /^\d{4}-\d\d-\d\d$/.test(d);

// ---- Apple Health text -------------------------------------------------------------------------------
// T:<sync day>;W:<dates>|<values>;K:...;P:...;C:...;F:...;X:<workout starts>|<types>|<durations>   "/" between items; weight is newest first
// The same function is in fitness/index.html: keep the two the same
export function parseHealth(text) {
  const weights = {}, all = {}, workouts = {};
  let synced = String(text).match(/T:\s*(\d{4}-\d\d-\d\d)/i)?.[1] || "";
  const raw = (t) => t.split(/[\/\n]/).map((x) => x.trim()), split = (t) => raw(t).filter(Boolean), day = (d) => /^\d{4}-\d\d-\d\d$/.test(d);
  // Shortcuts writes a duration in several styles: 0:45:10, 45:10, "45 min", "1 hr 5 min", or plain seconds
  const minutes = (s) => {
    const c = s.match(/^(\d+):(\d\d)(?::(\d\d))?$/);
    if (c) return Math.round(c[3] ? +c[1] * 60 + +c[2] : +c[1]);
    s = s.replace(/,(?=\d{3})/g, "");
    if (/^[\d.]+\s*s/i.test(s)) return Math.round(parseFloat(s) / 60);   // "2,440.342 secs"
    const h = s.match(/([\d.]+)\s*h/i), m = s.match(/([\d.]+)\s*m/i);
    if (h || m) return Math.round((h ? +h[1] * 60 : 0) + (m ? +m[1] : 0));
    const n = parseFloat(s.replace(/,(?=\d{3})/g, "").replace(",", "."));
    return isFinite(n) ? Math.round(n >= 300 ? n / 60 : n) : 0;
  };
  for (const seg of String(text).split(";")) {
    const x = seg.match(/^\s*X:([^|]*)\|([^|]*)\|(.*)$/is);
    if (x) {                                                        // X:<start times>|<types>|<durations>
      const [ds, ts, us] = [x[1], x[2], x[3]].map(raw);
      if (ds.length === ts.length && ds.length === us.length) ds.forEach((d, i) => {
        const p = d.match(/^(\d{4}-\d\d-\d\d)[ T,]+(\d\d?)[:.](\d\d)\s*([ap]m)?/i);
        if (!p || !ts[i]) return;
        const hr = p[4] ? (+p[2] % 12) + (/p/i.test(p[4]) ? 12 : 0) : +p[2];
        workouts[p[1] + " " + String(hr).padStart(2, "0") + ":" + p[3]] = { t: ts[i].slice(0, 40), m: minutes(us[i]) };
      });
      continue;
    }
    const m = seg.match(/^\s*([WKPCF]):([^|]*)\|(.*)$/is);
    if (!m) continue;
    const g = m[1].toLowerCase(), ds = split(m[2]), vs = split(m[3]);
    if (ds.length !== vs.length) continue;                        // lists that don't line up are ignored, never guessed
    ds.forEach((d, i) => {
      const v = parseFloat(vs[i].replace(/,(?=\d{3})/g, "").replace(",", "."));
      if (!day(d) || !isFinite(v)) return;
      if (g === "w") { if (v >= 40 && v <= 200) weights[d] = Math.round(v * 10) / 10; }   // keeps the day's earliest reading
      else if (v > 0) (all[d] ??= {})[g] = (all[d][g] || 0) + v;   // a missing or zero day is "not logged"
    });
  }
  synced ||= Object.keys(all).sort().at(-1) || "";
  const nut = {}; let live = null;
  for (const d in all) {
    for (const g in all[d]) all[d][g] = Math.round(all[d][g]);
    if (d === synced) live = all[d];                               // the sync day is still being logged
    else if (d < synced && d >= add(synced, -12)) nut[d] = all[d]; // the oldest day of the window may be cut short
  }
  return { synced, weights, nut, live, workouts };
}
// Workouts already kept, brought up to date with the latest list (one deleted in Apple Health goes too)
export function keepWorkouts(old, a) {
  const o = { ...old };
  const first = Object.keys(a.workouts).sort()[0];                 // the list may stop at the latest 20, so nothing older than it is touched
  if (first) for (const k in o) if (k >= first && k.slice(0, 10) <= a.synced) delete o[k];
  return Object.fromEntries(Object.entries({ ...o, ...a.workouts }).sort(([x], [y]) => (x < y ? -1 : 1)));
}

// ---- Web calls ---------------------------------------------------------------------------------------
async function http(name, url, opt, tries = 4) {
  for (let i = 1; ; i++) {
    let r;
    try { r = await fetch(url, { ...opt, signal: AbortSignal.timeout(30000) }); } catch { r = null; }
    if (r?.ok) return r.json();
    const again = !r || r.status === 429 || r.status >= 500;
    // A create is only repeated when it was definitely turned away, so rows can't be doubled
    if (!again || i >= tries || (opt.create && r?.status !== 429)) throw Object.assign(new Error(`${name}: ${r ? "HTTP " + r.status : "no answer"}`), { safe: true, status: r?.status });
    await wait(Math.min(20, Number(r?.headers.get("retry-after")) || i * 2) * 1000);
  }
}
const gh = (method, path, body) => http("GitHub " + method, GH + path, { method, create: method === "POST", headers: { Authorization: "Bearer " + process.env.GIST_TOKEN, Accept: "application/vnd.github+json", "User-Agent": "fitness-sync" }, body: body && JSON.stringify(body) });
const no = async (method, path, body, create) => { await wait(process.env.NOTION_API ? 0 : 340); return http("Notion " + method, NO + path, { method, create, headers: { Authorization: "Bearer " + process.env.NOTION_TOKEN, "Notion-Version": "2022-06-28", "Content-Type": "application/json" }, body: body && JSON.stringify(body) }); };

// ---- Notion rows -------------------------------------------------------------------------------------
const LABEL = { sam: "Sam: main", samx: "Sam: optional", motion: "Motion", run: "Run or turbo", commute: "Bike commute", fun: "Fun ride or swim", other: "Other" };
const KEY = Object.fromEntries(Object.entries(LABEL).map(([k, v]) => [v, k]));
const FOOD = { k: "Calories", p: "Protein g", c: "Carbs g", f: "Fat g" };
const plain = (p) => (p?.rich_text || p?.title || []).map((x) => x.plain_text ?? x.text?.content ?? "").join("");
// "2026-07-01T06:10:00.000+00:00" -> "2026-07-01 07:10", the clock time where the workout happened
const local = (t) => (/T.*(Z|[+-]\d\d:\d\d)$/.test(t) ? new Date(t).toLocaleString("sv-SE", { timeZone: "Europe/London" }) : t.replace("T", " ")).slice(0, 16);
const row = (x) => {
  const p = x.properties;
  return { id: x.id.replace(/-/g, ""), made: x.created_time || "", type: p.Type?.select?.name, date: (p.Date?.date?.start || "").slice(0, 10), end: (p.Date?.date?.end || "").slice(0, 10), at: local(p.Date?.date?.start || ""), t: (n) => plain(p[n]), n: (n) => p[n]?.number ?? null, s: (n) => p[n]?.select?.name || null, m: (n) => (p[n]?.multi_select || []).map((o) => o.name), b: (n) => !!p[n]?.checkbox, u: (n) => p[n]?.url || "" };
};
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== "" && v !== false && !(Array.isArray(v) && !v.length)));
const yn = (v) => (v === "Yes" ? "yes" : v === "No" ? "no" : null);
const read = {
  days: (r) => clean({ sessions: r.m("Sessions").map((l) => KEY[l] || l), food: yn(r.s("Food first")), feel: r.n("Feel"), win: r.t("Win"), block: r.t("In the way"), kg: r.n("Weight kg"), photo: r.b("Photo taken"), refeed: yn(r.s("Refeed")) }),
  pbs: (r) => clean({ name: r.t("Name"), score: r.t("Score"), date: r.date }),
  blocks: (r) => clean({ name: r.t("Name"), start: r.date, end: r.end || r.date, train: r.t("Training target"), food: r.t("Nutrition target"), focus: r.t("My focus") }),
  targets: (r) => ({ start: r.date, ref: /^refeed/i.test(r.t("Name")), ...foodOf(r) }),
};
const foodOf = (r) => clean(Object.fromEntries(Object.entries(FOOD).map(([g, c]) => [g, r.n(c)])));
const text = (s) => { const c = [...String(s || "")], out = []; for (let i = 0; i < c.length; i += 1900) out.push({ text: { content: c.slice(i, i + 1900).join("") } }); return out; };
const W = {
  title: (v) => ({ title: text(v) }), text: (v) => ({ rich_text: text(v) }), num: (v) => ({ number: v ?? null }), sel: (v) => ({ select: v ? { name: v } : null }),
  yn: (v) => W.sel(v && (v === "yes" ? "Yes" : "No")), date: (s, e) => ({ date: { start: s, end: e || null } }),
};
// app field -> [Notion column, value to write]
const WRITE = {
  days: { sessions: (v) => ["Sessions", { multi_select: (v || []).map((k) => ({ name: LABEL[k] || k })) }], food: (v) => ["Food first", W.yn(v)], feel: (v) => ["Feel", W.num(v)], win: (v) => ["Win", W.text(v)], block: (v) => ["In the way", W.text(v)], kg: (v) => ["Weight kg", W.num(v)], photo: (v) => ["Photo taken", { checkbox: !!v }], refeed: (v) => ["Refeed", W.yn(v)] },
  pbs: { name: (v) => ["Name", W.title(v)], score: (v) => ["Score", W.text(v)], date: (v) => ["Date", W.date(v)] },
  blocks: { name: (v) => ["Name", W.title(v)], start: (v, o) => ["Date", W.date(o.start, o.end)], end: (v, o) => ["Date", W.date(o.start, o.end)], train: (v) => ["Training target", W.text(v)], food: (v) => ["Nutrition target", W.text(v)], focus: (v) => ["My focus", W.text(v)] },
  targets: { start: (v) => ["Date", W.date(v)], ref: (v) => ["Name", W.title(v ? "Refeed day target" : "Normal day target")], ...Object.fromEntries(Object.entries(FOOD).map(([g, c]) => [g, (v) => [c, W.num(v)]])) },
};
const TYPE = { days: "Day", pbs: "PB", blocks: "Block", targets: "Target" };
const same = (a, b) => { const z = (v) => (Array.isArray(v) ? [...v].sort().join("\n") : String(v ?? "")).trim(); return z(a || null) === z(b || null); };
// Only columns that differ, so nothing else in the row is touched
export function changes(kind, want, have) {
  const out = {};
  for (const k in WRITE[kind]) if (!same(want[k], have?.[k])) { const [c, v] = WRITE[kind][k](want[k], want); out[c] = v; }
  return out;
}

// ---- Main --------------------------------------------------------------------------------------------
async function database() {
  const r = await no("POST", "/search", { query: "Fitness", filter: { property: "object", value: "database" }, page_size: 50 });
  return r.results.find((d) => d.properties?.["Food first"] && d.properties?.["Apple Health"]);
}
async function main() {
  for (const k of ["GIST_TOKEN", "NOTION_TOKEN"]) if (!process.env[k]) stop("Missing secret " + k);
  const base = await database(), db = base?.id;
  if (!db) {
    if (process.env.GITHUB_EVENT_NAME === "schedule") return console.log("Not set up yet: Notion hasn't shared the Fitness database. Nothing done.");
    stop("Notion hasn't shared the Fitness database with this connection. Add it in the connection's content access, then run again.");
  }
  let rows = [], cur;
  do { const p = await no("POST", `/databases/${db}/query`, { page_size: 100, ...(cur ? { start_cursor: cur } : {}) }); rows.push(...p.results.map(row)); cur = p.has_more ? p.next_cursor : null; } while (cur);
  rows.sort((a, b) => (a.made < b.made ? -1 : 1));                 // if a day was ever doubled, the first row counts
  const of = (t) => rows.filter((r) => r.type === t && isDay(r.date)), byDate = (t) => { const o = {}; for (const r of of(t)) o[r.date] ??= r; return o; };
  const dayRows = byDate("Day"), nutRows = byDate("Nutrition"), kgRows = byDate("Weight");

  const list = await gh("GET", "/gists?per_page=100");
  const found = list.filter((g) => g.files?.["fitness.json"]).sort((a, b) => (a.created_at < b.created_at ? -1 : 1))[0];
  let app, old = {}, gist = null, phone = "";
  if (found) {
    gist = await gh("GET", "/gists/" + found.id);
    const f = gist.files["fitness.json"], h = gist.files["health.json"];
    phone = gist.files["apple.txt"]?.truncated ? "" : gist.files["apple.txt"]?.content || "";
    if (f.truncated || h?.truncated) stop("The data file is too large to read safely. Nothing done.");
    try { app = JSON.parse(f.content); old = h ? JSON.parse(h.content) : {}; } catch { stop("The data file is damaged. Nothing done."); }
    if (!app?.days) stop("The data file is damaged. Nothing done.");
  } else {
    let cfg = {};
    try { cfg = JSON.parse(rows.find((r) => r.type === "Sync" && r.t("Name") === "Fitness app text")?.t("Win") || "{}"); } catch { /* optional */ }
    app = { v: 1, days: Object.fromEntries(Object.entries(dayRows).map(([d, r]) => [d, read.days(r)])), cfg };
    for (const k of ["pbs", "blocks", "targets"]) app[k] = Object.fromEntries(of(TYPE[k]).map((r) => [r.id, read[k](r)]));
  }

  // Food and weight. Notion's own rows are the history; Apple Health corrects anything still inside its window
  const raw = rows.filter((r) => r.type === "Sync").map((r) => r.t("Apple Health")).find(Boolean) || "";
  const viaNotion = parseHealth(raw), viaPhone = parseHealth(phone), h = viaPhone.synced && viaPhone.synced >= viaNotion.synced ? viaPhone : viaNotion, wo = keepWorkouts(old.wo, viaPhone);
  const n = { made: 0, changed: 0 }, map = { ...old.map }, weights = {}, nut = {};
  const save = async (id, props) => { if (id) { await no("PATCH", "/pages/" + id, { properties: props }); n.changed++; return id; } const r = await no("POST", "/pages", { parent: { database_id: db }, properties: props }, true); n.made++; return r.id.replace(/-/g, ""); };
  for (const d in nutRows) nut[d] = foodOf(nutRows[d]);
  for (const d in kgRows) if (kgRows[d].n("Weight kg")) weights[d] = kgRows[d].n("Weight kg");
  const gistFiles = async (extra) => {
    const takes = Object.fromEntries(Object.entries(dayRows).map(([d, r]) => [d, r.t("Takeaway")]).filter(([, t]) => t));
    const next = { v: 1, synced: h.synced, live: h.live, nut, weights, takes, wo, sam, map };
    const files = JSON.stringify(next) === JSON.stringify(old) ? { ...extra } : { "health.json": { content: JSON.stringify(next) }, ...extra };
    if (!Object.keys(files).length) return;
    if (gist) await gh("PATCH", "/gists/" + gist.id, { files }); else gist = await gh("POST", "/gists", { description: "Fitness data", public: false, files });
    old = next;
  };
  // Sam's sessions still to do, kept in Notion by the TrueCoach skill
  const sam = of("Programme").filter((r) => r.s("Status") === "To do").map((r) => ({ n: r.t("Name"), d: r.date, l: r.u("Link"), w: r.t("Main work").slice(0, 80), k: r.t("Needs").slice(0, 80) })).sort((a, b) => (a.d < b.d ? -1 : 1));
  const jobs = [];
  for (const d in h.nut) { const v = h.nut[d], o = nut[d] || {}, pr = {}; for (const g in v) if (v[g] !== o[g]) pr[FOOD[g]] = W.num(v[g]); nut[d] = { ...o, ...v }; if (Object.keys(pr).length) jobs.push([nutRows[d]?.id, nutRows[d] ? pr : { Name: W.title("Apple Health"), Type: W.sel("Nutrition"), Date: W.date(d), ...pr }]); }
  for (const d in h.weights) {
    const kg = h.weights[d], r = kgRows[d];
    if (!r) jobs.push([null, { Name: W.title("Apple Health"), Type: W.sel("Weight"), Date: W.date(d), "Weight kg": W.num(kg) }]);
    else if (r.t("Name") !== "Apple Health" || r.n("Weight kg") === kg || d < add(h.synced || d, -12)) continue;   // hand-entered weights are left alone
    else jobs.push([r.id, { "Weight kg": W.num(kg) }]);
    weights[d] = kg;
  }
  if (base.properties.Minutes) {
    const have = Object.fromEntries(rows.filter((r) => r.type === "Workout").map((r) => [r.at, r]));
    for (const k in wo) {
      const x = wo[k], r = have[k], pr = { Name: W.title(x.t), Minutes: W.num(x.m || null) };
      if (!r) jobs.push([null, { ...pr, Type: W.sel("Workout"), Date: { date: { start: k.replace(" ", "T") + ":00", time_zone: "Europe/London" } } }]);
      else if (r.t("Name") !== x.t || (r.n("Minutes") || 0) !== (x.m || 0)) jobs.push([r.id, pr]);
    }
  }
  // The app gets its data first, so a Notion problem can't hold it up
  await gistFiles(found ? {} : { "fitness.json": { content: JSON.stringify(app) } });
  for (const [id, pr] of jobs) await save(id, pr);

  // App -> Notion. The app wins, except takeaways, which only the chat writes
  const named = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  try {
    for (const d of Object.keys(app.days).filter(isDay).sort()) {
      const r = dayRows[d], pr = changes("days", app.days[d], r && read.days(r));
      if (Object.keys(pr).length) await save(r?.id, r ? pr : { Name: W.title(named(d)), Type: W.sel("Day"), Date: W.date(d), ...pr });
    }
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    for (const k of ["pbs", "blocks", "targets"]) for (const id in app[k] || {}) {
      const x = app[k][id], nid = map[id] || (/^[0-9a-f]{32}$/.test(id) ? id : null), r = nid && by[nid];
      if ((nid && !r) || !isDay(x.date || x.start || "")) continue;  // deleted in Notion on purpose: don't bring it back
      const pr = changes(k, x, r && read[k](r));
      if (r ? Object.keys(pr).length : true) { const made = await save(r?.id, r ? pr : { Type: W.sel(TYPE[k]), ...pr, ...(k === "targets" ? { Name: W.title(x.ref ? "Refeed day target" : "Normal day target") } : {}) }); if (!r) map[id] = made; }
    }
  } finally { await gistFiles({}); }                                // remembers which rows were made, even after a failure
  console.log(`${found ? "Synced" : "Created the Fitness data"}: ${Object.keys(app.days).length} days, ${Object.keys(nut).length} food days, ${Object.keys(weights).length} weights, ${Object.keys(wo).length} workouts, ${sam.length} sessions to do. Notion rows: ${n.made} added, ${n.changed} updated.`);
}
if (import.meta.url === pathToFileURL(process.argv[1] || "").href) main().catch((e) => { console.log(e.safe ? e.message : "Failed: " + e.name); process.exit(1); });
