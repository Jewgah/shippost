import { describe, it, expect, afterEach } from "vitest";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";

// Acceptance check (loopit SP-09): app/scripts/smoke.mjs is a READ-ONLY headless Playwright smoke of
// /, /stats, /replies and /settings against SMOKE_BASE. It NEVER runs against the live app: every run
// here points SMOKE_BASE at an invented fixture server on 127.0.0.1 with an ephemeral port, whose
// pages copy the roles, labels and texts of the real components (TopPicks, VideoStudio, videoKinds,
// IdeaButton, GeneratePanel, RepliesBoard).

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "..");
const SCRIPT = path.join(APP, "scripts", "smoke.mjs");

const KINDS: [string, string][] = [
  ["social-clip", "Social clip"],
  ["scenario-ad", "Scenario ad (story)"],
  ["app-moment", "App moment ad"],
  ["product-demo", "Product demo"],
  ["launch-video", "Launch video"],
  ["logo-reveal", "Logo reveal"],
];

interface Opts {
  homeDropdown?: boolean;
  kinds?: [string, string][];
  ideaDialog?: boolean;
  thread?: "answered" | "none";
  answeredAt?: "top" | "bottom";
  statsConsoleError?: boolean;
  settingsStatus?: number;
  repliesThrow?: boolean;
  homePostOnLoad?: boolean;
  ideaClickDelete?: boolean;
}

interface Hit {
  method: string;
  url: string;
}

const page = (title: string, body: string, script: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>${title}</title></head><body>` +
  `<header><a href="/">shippost</a> <a href="/stats">Stats</a> <a href="/settings">Settings</a></header>` +
  `<main>${body}</main><script>${script}</script></body></html>`;

function homePage(o: Opts): string {
  const kinds = JSON.stringify(o.kinds ?? KINDS);
  const dropdown =
    o.homeDropdown === false
      ? `<p>Every pick is posted. Refill the list with /shippost.</p>`
      : `<select aria-label="Which list"><option value="top">Top 3 to post</option><option value="ideas" disabled>Top 0 viral ideas</option></select>`;
  const body = `
<section><h1>Your drafts</h1>
  <button type="button" id="ideaBtn"><span aria-hidden="true">\u{1F4A1}</span> Viral next post idea</button>
  <a href="/replies"><span aria-hidden="true">\u{1F4AC}</span> Answer comments</a>
  <button type="button" id="genDrafts"><span>Generate drafts</span></button>
</section>
<section>${dropdown}<span>0 posted \u00B7 0 on the bench</span>
  <ul><li><button type="button">Invented hook one for the fixture</button></li><li><button type="button">Invented hook two</button></li></ul>
  <div aria-label="Video for this post"><span>Media</span>
    <button type="button" aria-expanded="false" id="plan">Plan it with AI</button>
    <button type="button" aria-expanded="false" id="about">About this media</button>
    <div style="position:relative" id="gmWrap"><button type="button" aria-expanded="false" id="gm">Generate media \u25BE</button></div>
  </div>
</section>`;
  const script = `
const probe = (n) => fetch('/__probe/' + n).catch(() => {});
const KINDS = ${kinds};
fetch('/api/video?draft=2026-12-01').then((r) => r.json()).catch(() => {});
fetch('/api/generate', { cache: 'no-store' }).then((r) => r.json()).catch(() => {});
fetch('/api/suggestions', { cache: 'no-store' }).then((r) => r.json()).catch(() => {});
${o.homePostOnLoad ? `fetch('/api/linkedin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'post' }) }).catch(() => {});` : ""}
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
document.getElementById('genDrafts').onclick = () => post('/api/generate', {});
document.getElementById('about').onclick = () => fetch('/api/media-about?date=2026-12-01&option=1', { cache: 'no-store' }).catch(() => {});
const gm = document.getElementById('gm');
let state = null;
function item(title, sub, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.setAttribute('role', 'menuitem');
  const t = document.createElement('span'); t.textContent = title; b.appendChild(t);
  if (sub) { const s = document.createElement('span'); s.textContent = sub; b.appendChild(s); }
  b.onclick = onClick;
  return b;
}
function render() {
  const old = document.getElementById('gmMenu');
  if (old) old.remove();
  gm.setAttribute('aria-expanded', String(state !== null));
  if (!state) return;
  const m = document.createElement('div');
  m.id = 'gmMenu';
  m.setAttribute('role', 'menu');
  if (state === 'main') {
    m.append(
      item('\u{1F5BC} Generate image', 'Local ComfyUI, about 1 to 2 min', () => { state = null; render(); post('/api/render', { date: '2026-12-01', option: 1 }); }),
      item('\u{1F3AC} Generate motion design video', 'Claude picks the concept, 5 to 40 min', () => { state = null; render(); post('/api/video', { action: 'make' }); }),
      item('\u{1F39E} Marketing-studio video \u25B8', 'Pick the type: ad, demo, clip\u2026', () => { state = 'kinds'; render(); probe('kinds'); }),
    );
  } else {
    m.append(item('\u25C2 Back', '', () => { state = 'main'; render(); }));
    for (const [k, label] of KINDS) m.append(item(label, '/' + k, () => { state = null; render(); post('/api/video', { action: 'make', kind: k }); }));
  }
  document.getElementById('gmWrap').appendChild(m);
}
gm.onclick = () => { state = state ? null : 'main'; render(); };
document.getElementById('ideaBtn').onclick = () => {
  ${o.ideaClickDelete ? `fetch('/api/drafts/2026-12-01', { method: 'DELETE' }).catch(() => {});` : ""}
  ${o.ideaDialog === false ? "return;" : ""}
  if (document.getElementById('ideaOverlay')) return;
  const ov = document.createElement('div');
  ov.id = 'ideaOverlay';
  ov.innerHTML = '<div role="dialog" aria-modal="true" aria-label="Viral next post idea"><h2>Viral next post idea</h2><p>What did you see or build? Paste screenshots straight into the box, or drop them.</p><button type="button" aria-label="Close">x</button><textarea rows="4"></textarea><button type="button">+ screenshot</button><button type="button" disabled>Give me 3 ideas</button></div>';
  document.body.appendChild(ov);
  ov.querySelector('[aria-label="Close"]').onclick = () => ov.remove();
  probe('idea');
};
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') { const ov = document.getElementById('ideaOverlay'); if (ov) ov.remove(); } });
`;
  return page("shippost", body, script);
}

function statsPage(o: Opts): string {
  const body = `<a href="/">\u2190 back</a><h1>Stats</h1><button type="button" id="refresh">Refresh stats</button>
<table><thead><tr><th>Post</th><th>Views</th></tr></thead><tbody><tr><td>Invented post <a href="/replies?urn=urn%3Ali%3Aactivity%3A1">Answer comments</a></td><td>1,234</td></tr></tbody></table>`;
  const script = `
document.getElementById('refresh').onclick = () => fetch('/api/stats', { method: 'POST' }).catch(() => {});
${o.statsConsoleError ? `console.error('boom-stats: invented console error');` : ""}
`;
  return page("shippost stats", body, script);
}

function settingsPage(): string {
  const body = `<a href="/">\u2190 back</a><h1>Settings</h1><button type="button" id="mode">Company mode: off</button><label>Brand name <input value="Invented brand"></label>`;
  const script = `document.getElementById('mode').onclick = () => fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"companyMode":true}' }).catch(() => {});`;
  return page("shippost settings", body, script);
}

function repliesPage(o: Opts): string {
  const body = `<a href="/">\u2190 back</a><h1>Answer comments</h1><p>Pick a post. Each comment gets a drafted reply: edit it, regenerate it, or post it under the comment.</p>
<div><aside><div>Your posts</div>
  <button type="button"><span>Invented native post one</span><span>2026-11-30 \u00B7 1,234 views \u00B7 4 comments</span></button>
  <button type="button"><span>Invented native post two</span><span>2026-11-20 \u00B7 99 views \u00B7 0 comments</span></button>
</aside><section id="main"><div><span>Your post \u00B7 2026-11-30</span><a href="https://www.linkedin.com/feed/update/urn:li:activity:1/" target="_blank" rel="noreferrer">Open on LinkedIn</a><button type="button" id="reload">Reload comments</button></div><p>Invented native post one</p></section></div>`;
  const script = `
const probe = (n) => fetch('/__probe/' + n).catch(() => {});
const urn = 'urn:li:activity:1';
const AT = ${JSON.stringify(o.answeredAt ?? "top")};
const main = document.getElementById('main');
const api = (b) => fetch('/api/replies', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
document.getElementById('reload').onclick = () => api({ action: 'load', urn }).catch(() => {});
let show = false;
function card(c) {
  const li = document.createElement('li');
  const a = document.createElement('a'); a.href = 'https://www.linkedin.com/in/' + c.profile + '/'; a.target = '_blank'; a.rel = 'noreferrer'; a.textContent = c.author; li.appendChild(a);
  if (c.answered) {
    const s = document.createElement('span'); s.textContent = 'Answered 11/30/2026'; li.appendChild(s);
  }
  const t = document.createElement('p'); t.textContent = c.text; li.appendChild(t);
  if (c.answered) {
    const r = document.createElement('p'); r.textContent = '\u21B3 ' + c.postedReply; li.appendChild(r);
  } else {
    const box = document.createElement('div');
    box.innerHTML = '<div>Your reply</div><textarea rows="2"></textarea><button type="button" class="regen">\u21BB Regenerate</button><button type="button" class="postit">Post this answer</button>';
    box.querySelector('textarea').value = c.draft;
    box.querySelector('.postit').onclick = () => api({ urn, key: c.key, action: 'post', text: c.draft }).catch(() => {});
    li.appendChild(box);
  }
  return li;
}
function render(thread) {
  const others = thread.comments.filter((c) => !c.mine);
  const open = others.filter((c) => !c.answered);
  const done = others.filter((c) => c.answered);
  let wrap = document.getElementById('thread');
  if (wrap) wrap.remove();
  wrap = document.createElement('div');
  wrap.id = 'thread';
  const head = document.createElement('div');
  const h2 = document.createElement('h2'); h2.textContent = 'To answer (' + open.length + ')'; head.appendChild(h2);
  if (done.length > 0) {
    const tg = document.createElement('button');
    tg.type = 'button';
    tg.textContent = (show ? 'Hide' : 'Show') + ' answered (' + done.length + ')';
    tg.onclick = () => { show = !show; if (show) probe('answered'); render(thread); };
    head.appendChild(tg);
  }
  wrap.appendChild(head);
  const ul = document.createElement('ul');
  const list = show ? (AT === 'bottom' ? [...open, ...done] : [...done, ...open]) : open;
  for (const c of list) ul.appendChild(card(c));
  wrap.appendChild(ul);
  main.appendChild(wrap);
}
function fail(msg) { const p = document.createElement('p'); p.textContent = msg; main.appendChild(p); }
(async () => {
  const j = await (await fetch('/api/replies?urn=' + encodeURIComponent(urn))).json().catch(() => ({}));
  if (j.thread) return render(j.thread);
  try { const k = await api({ action: 'load', urn }); if (k.thread) render(k.thread); } catch (e) { fail(e.message); }
})();
${o.repliesThrow ? `setTimeout(() => { throw new Error('kaboom-replies: invented uncaught error'); }, 50);` : ""}
`;
  return page("shippost replies", body, script);
}

const THREAD = {
  urn: "urn:li:activity:1",
  post: "Invented native post one",
  readAt: "2026-11-30T10:00:00.000Z",
  comments: [
    { key: "c1", profile: "ana-invented", author: "Ana Invented", headline: "Builder", text: "Open comment one", mine: false, answered: false, draft: "Thanks Ana" },
    { key: "c2", profile: "bo-invented", author: "Bo Invented", headline: "Dev", text: "Open comment two", mine: false, answered: false, draft: "Good point Bo" },
    { key: "c3", profile: "cy-invented", author: "Cy Invented", headline: "PM", text: "Answered comment three", mine: false, answered: true, postedReply: "Replied to Cy", postedAt: "2026-11-30T11:00:00.000Z" },
    { key: "c4", profile: "di-invented", author: "Di Invented", headline: "CTO", text: "Answered comment four", mine: false, answered: true, postedReply: "Replied to Di", postedAt: "2026-11-30T12:00:00.000Z" },
  ],
};

let servers: http.Server[] = [];
afterEach(async () => {
  await Promise.all(servers.map((s) => new Promise((r) => s.close(() => r(null)))));
  servers = [];
});

async function fixture(o: Opts): Promise<{ base: string; hits: Hit[] }> {
  const hits: Hit[] = [];
  const server = http.createServer((req, res) => {
    const method = req.method ?? "GET";
    const url = req.url ?? "/";
    hits.push({ method, url });
    req.resume();
    const u = new URL(url, "http://fixture");
    const html = (status: number, s: string) => {
      res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
      res.end(s);
    };
    const json = (v: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(v));
    };
    if (method !== "GET" && method !== "HEAD") return json({ ok: true });
    if (u.pathname === "/") return html(200, homePage(o));
    if (u.pathname === "/stats") return html(200, statsPage(o));
    if (u.pathname === "/network") return html(200, page("shippost network", `<a href="/">\u2190 back</a><h1>Grow your network</h1>`, ""));
    if (u.pathname === "/settings") return o.settingsStatus ? html(o.settingsStatus, "<!doctype html><title>Error</title><h1>Internal Server Error</h1>") : html(200, settingsPage());
    if (u.pathname === "/replies") return html(200, repliesPage(o));
    if (u.pathname.startsWith("/__probe/")) {
      res.writeHead(204);
      return res.end();
    }
    if (u.pathname === "/api/video") return json({ job: null, jobs: {}, chat: [], brief: null });
    if (u.pathname === "/api/generate") return json({ running: false });
    if (u.pathname === "/api/suggestions") return json({ projects: [], categories: [] });
    if (u.pathname === "/api/replies") return json({ thread: o.thread === "none" ? null : THREAD });
    if (u.pathname === "/api/media-about") return json({ kind: null });
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, hits };
}

function run(cmd: string, args: string[], base: string, timeoutMs = 150_000): Promise<{ code: number | null; out: string; ms: number }> {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base) || base.endsWith(":3030")) throw new Error(`refusing to run the smoke against ${base}`);
  const t0 = Date.now();
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: APP, env: { ...process.env, SMOKE_BASE: base, CI: "1" } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, ms: Date.now() - t0 });
    });
  });
}
const smoke = (base: string) => run(process.execPath, [SCRIPT], base);

const lines = (out: string) => out.split(/\r?\n/);
const failLines = (out: string) => lines(out).filter((l) => /^\s*FAIL\b/.test(l));
const nonGet = (hits: Hit[]) => hits.filter((h) => h.method !== "GET" && h.method !== "HEAD");
const got = (hits: Hit[], prefix: string) => hits.some((h) => h.method === "GET" && h.url.startsWith(prefix));

describe("SP-09 healthy app", () => {
  it("passes, drives the menus, dialog and answered toggle, and never lets a write through", async () => {
    const fx = await fixture({ thread: "answered" });
    const r = await smoke(fx.base);
    expect(r.out, `SP09-HEALTHY: smoke must print "smoke: N checks passed"\n${r.out}`).toMatch(/smoke: \d+ checks passed/);
    expect(r.code, `SP09-HEALTHY: smoke must exit 0 on a healthy app\n${r.out}`).toBe(0);
    expect(failLines(r.out), "SP09-HEALTHY: no FAIL line on a healthy app").toEqual([]);
    const n = Number(/smoke: (\d+) checks passed/.exec(r.out)?.[1]);
    expect(n, "SP09-HEALTHY: at least 5 checks counted").toBeGreaterThanOrEqual(5);
    for (const p of ["/", "/stats", "/replies", "/settings"]) expect(fx.hits.some((h) => h.method === "GET" && h.url.split("?")[0] === p), `SP09-HEALTHY: page ${p} loaded`).toBe(true);
    // Positive controls: the page scripts ran and the smoke really clicked through.
    expect(got(fx.hits, "/api/video"), "SP09-HEALTHY: page GETs reach the app").toBe(true);
    expect(got(fx.hits, "/__probe/kinds"), "SP09-HEALTHY: the marketing-studio submenu was opened").toBe(true);
    expect(got(fx.hits, "/__probe/idea"), "SP09-HEALTHY: the Viral next post idea dialog was opened").toBe(true);
    expect(got(fx.hits, "/__probe/answered"), "SP09-HEALTHY: Show answered was clicked").toBe(true);
    // Read-only: nothing but GETs reached the server, and the AI-backed About panel was never opened.
    expect(nonGet(fx.hits), "SP09-HEALTHY: no non-GET request may reach the app").toEqual([]);
    expect(got(fx.hits, "/api/media-about"), "SP09-HEALTHY: About this media must never be opened").toBe(false);
  }, 180_000);

  it("blocks the replies board's own on-load thread read as a non-failing blocked line", async () => {
    const fx = await fixture({ thread: "none" });
    const r = await smoke(fx.base);
    const blocked = lines(r.out).filter((l) => /blocked/i.test(l) && l.includes("/api/replies") && !/^\s*FAIL\b/.test(l));
    expect(blocked.length, `SP09-BLOCKED: a "blocked" line naming /api/replies is expected\n${r.out}`).toBeGreaterThanOrEqual(1);
    expect(r.code, `SP09-BLOCKED: the known on-load replies read must not fail the smoke\n${r.out}`).toBe(0);
    expect(r.out).toMatch(/smoke: \d+ checks passed/);
    expect(got(fx.hits, "/api/replies?urn="), "SP09-BLOCKED: the replies GET still goes through").toBe(true);
    expect(nonGet(fx.hits), "SP09-BLOCKED: the POST /api/replies must be aborted before the app").toEqual([]);
  }, 180_000);
});

describe("SP-09 broken app", () => {
  it("reports one FAIL line per page fault and aborts every write", async () => {
    const fx = await fixture({ thread: "answered", statsConsoleError: true, settingsStatus: 500, repliesThrow: true, homePostOnLoad: true, ideaClickDelete: true });
    const r = await smoke(fx.base);
    const f = failLines(r.out);
    const has = (pred: (l: string) => boolean, what: string) => expect(f.some(pred), `SP09-FAULT-LINE: no FAIL line for ${what}\n${r.out}`).toBe(true);
    has((l) => l.includes("/stats") && l.includes("boom-stats"), "the console error on /stats");
    has((l) => l.includes("/settings") && l.includes("500"), "/settings answering 500");
    has((l) => l.includes("kaboom-replies"), "the uncaught page error on /replies");
    has((l) => l.includes("POST") && l.includes("/api/linkedin"), "the POST fired on load by /");
    has((l) => l.includes("DELETE") && l.includes("/api/drafts"), "the DELETE fired by the Viral next post idea click");
    expect(r.code, `SP09-FAULT: smoke must exit 1\n${r.out}`).toBe(1);
    expect(r.out).not.toMatch(/smoke: \d+ checks passed/);
    expect(nonGet(fx.hits), "SP09-FAULT: no write may reach the app").toEqual([]);
    expect(got(fx.hits, "/__probe/kinds"), "SP09-FAULT: the smoke keeps going after a failure").toBe(true);
  }, 180_000);

  it("fails on a missing dropdown, an incomplete video-type submenu, a dead idea button and answered cards added at the bottom", async () => {
    const fx = await fixture({ thread: "answered", homeDropdown: false, kinds: KINDS.slice(0, 5), ideaDialog: false, answeredAt: "bottom" });
    const r = await smoke(fx.base);
    const f = failLines(r.out);
    const has = (re: RegExp, what: string) => expect(f.some((l) => re.test(l)), `SP09-WIDGET-LINE: no FAIL line for ${what}\n${r.out}`).toBe(true);
    has(/Which list/, "the missing list dropdown");
    has(/Logo reveal|marketing-studio|video type/i, "the submenu missing a video type");
    has(/Viral next post idea/, "the idea dialog that does not open");
    has(/answered/i, "answered cards not added right under the toggle");
    expect(f.length, `SP09-WIDGET-LINE: four separate faults, four FAIL lines\n${r.out}`).toBeGreaterThanOrEqual(4);
    expect(r.code, `SP09-WIDGET: smoke must exit 1\n${r.out}`).toBe(1);
    expect(nonGet(fx.hits), "SP09-WIDGET: no write may reach the app").toEqual([]);
  }, 180_000);
});

describe("SP-09 app not running", () => {
  it("npm run smoke exits 2 with a clear message naming the base URL", async () => {
    const probeServer = http.createServer();
    await new Promise<void>((r) => probeServer.listen(0, "127.0.0.1", () => r()));
    const { port } = probeServer.address() as AddressInfo;
    await new Promise((r) => probeServer.close(() => r(null)));
    const base = `http://127.0.0.1:${port}`;
    const r = await run("npm", ["run", "--silent", "smoke"], base, 90_000);
    expect(r.out, `SP09-NOT-RUNNING: the message must name ${base}\n${r.out}`).toContain(`127.0.0.1:${port}`);
    expect(r.code, `SP09-NOT-RUNNING: exit 2 when nothing listens\n${r.out}`).toBe(2);
    expect(r.out).not.toMatch(/smoke: \d+ checks passed/);
    expect(r.ms, "SP09-NOT-RUNNING: answers within 60 s").toBeLessThan(60_000);
  }, 120_000);
});
