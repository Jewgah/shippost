import { describe, it, expect, afterEach } from "vitest";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";

// Acceptance check (loopit SP-LB): scripts/smoke.mjs still finds the board's list switch whether it is
// the new "Which list" button group or the old "Which list" dropdown, and still prints a FAIL line
// naming "Which list" when the board has neither. Runs a real headless Chromium against throwaway
// local servers (never :3030). The fixtures have none of the other board widgets: those FAIL lines
// are ignored here, only the lines naming "Which list" count.

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const servers: http.Server[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

const SWITCH = {
  group:
    `<div role="group" aria-label="Which list"><button type="button" aria-pressed="true">Top 3 to post</button>` +
    `<button type="button" aria-pressed="false">Top 2 viral ideas</button></div>`,
  select: `<select aria-label="Which list"><option value="top">Top 3 to post</option><option value="ideas">Top 2 viral ideas</option></select>`,
  neither: `<p>Top 3 to post</p>`,
};

async function fixture(kind: keyof typeof SWITCH) {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><title>t</title><link rel="icon" href="data:,"><main>${req.url === "/" ? `<section>${SWITCH[kind]}<span>0 posted</span></section>` : `<p>${req.url}</p>`}</main>`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  servers.push(server);
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits };
}

function smoke(base: string): Promise<string> {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base) || base.endsWith(":3030")) throw new Error(`refusing ${base}`);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(APP, "scripts", "smoke.mjs")], { cwd: APP, env: { ...process.env, SMOKE_BASE: base, CI: "1" } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), 150_000);
    child.on("close", () => {
      clearTimeout(timer);
      resolve(out);
    });
  });
}

const whichListFails = (out: string) => out.split(/\r?\n/).filter((l) => /^\s*FAIL\b/.test(l) && /Which list/.test(l));

describe("SP-LB smoke: the 'Which list' check", () => {
  it("accepts the button group and the old dropdown, and FAILs naming 'Which list' when neither is there", async () => {
    const [g, s, n] = await Promise.all([fixture("group"), fixture("select"), fixture("neither")]);
    const [outG, outS, outN] = await Promise.all([smoke(g.base), smoke(s.base), smoke(n.base)]);
    // Positive controls: every run really loaded the home page and reached the end of the smoke.
    for (const [fx, out] of [[g, outG], [s, outS], [n, outN]] as const) {
      expect(fx.hits, `SPLB-SMOKE-RAN: the home page was loaded\n${out}`).toContain("GET /");
      expect(out, `SPLB-SMOKE-RAN: the smoke ran to its summary line\n${out}`).toMatch(/^smoke: /m);
    }
    expect(whichListFails(outN).length, `SPLB-SMOKE-NEITHER: a board with no list switch must print a FAIL line naming "Which list"\n${outN}`).toBeGreaterThanOrEqual(1);
    expect(whichListFails(outS), `SPLB-SMOKE-SELECT: the old dropdown must still pass the "Which list" check\n${outS}`).toEqual([]);
    expect(whichListFails(outG), `SPLB-SMOKE-GROUP: the button group must pass the "Which list" check\n${outG}`).toEqual([]);
  }, 175_000);
});
