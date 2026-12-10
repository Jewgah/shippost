import { describe, it, expect, afterEach } from "vitest";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";

// scripts/smoke.mjs and the channel tabs: /facebook, /instagram and /reddit are loaded when the home
// page's Channel switch links to them, a switch without one of them is a FAIL line, and a home page
// with no switch at all skips them. Runs a real headless Chromium against a throwaway local server
// (never :3030). The home fixture has none of the board widgets, so those FAIL too: ignored here.

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const servers: http.Server[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function fixture(tabs: string[] | null) {
  const hits: string[] = [];
  const nav = tabs === null ? "" : `<nav aria-label="Channel">${tabs.map((t) => `<a href="${t}">${t}</a>`).join("")}</nav>`;
  const server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><title>t</title>${req.url === "/" ? nav : ""}<p>${req.url}</p>`);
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
    const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.on("close", () => {
      clearTimeout(timer);
      resolve(out);
    });
  });
}

describe("smoke: the channel tab pages", () => {
  it("loads every tab page the switch links to, and FAILs a page the switch has no tab for", async () => {
    const fx = await fixture(["/", "/x", "/facebook", "/instagram"]);
    const out = await smoke(fx.base);
    expect(fx.hits).toContain("GET /facebook");
    expect(fx.hits).toContain("GET /instagram");
    expect(fx.hits).not.toContain("GET /reddit");
    expect(out).toMatch(/^FAIL \/reddit: no tab for it in the top bar's Channel switch/m);
    expect(out).not.toMatch(/^FAIL \/facebook/m);
  }, 130_000);

  it("skips the tab pages when the home page has no Channel switch", async () => {
    const fx = await fixture(null);
    const out = await smoke(fx.base);
    for (const p of ["/facebook", "/instagram", "/reddit"]) {
      expect(out).toContain(`skip: ${p}: the home page has no Channel switch`);
      expect(fx.hits).not.toContain(`GET ${p}`);
    }
  }, 130_000);
});
