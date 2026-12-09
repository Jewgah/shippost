import "server-only";
import { spawn } from "node:child_process";
import { loadConfig } from "@/lib/config";

/**
 * One headless `claude -p` call on the author's own subscription (the engine's claudeBin + model).
 * `readDirs` lets it Read files there (pasted screenshots); no other tool, no MCP server.
 */
export function askClaude(prompt: string, { readDirs = [] as string[], timeoutMs = 240_000 } = {}): Promise<string> {
  const c = loadConfig();
  // Strangers' comment text lands in these prompts: no tool and no MCP server beyond Read on the
  // pasted screenshots, so an injected "run this" has nothing to run (the global Bash allow included).
  const args = ["-p", prompt, "--model", c.engine.model, "--output-format", "text", "--strict-mcp-config", "--tools", readDirs.length ? "Read" : ""];
  if (readDirs.length) args.push("--add-dir", ...readDirs);
  return new Promise((resolve, reject) => {
    const child = spawn(c.engine.claudeBin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && out.trim()) resolve(out);
      else reject(new Error(`claude exited ${code}: ${(err || out).trim().split("\n").slice(-2).join(" ").slice(0, 300)}`));
    });
  });
}

/** The first JSON value in a model answer (it may wrap it in prose or a fence). */
export function firstJson<T>(text: string): T {
  const start = text.search(/[[{]/);
  if (start < 0) throw new Error("the model answered without JSON");
  const open = text[start];
  const close = open === "{" ? "}" : "]";
  for (let end = text.lastIndexOf(close); end > start; end = text.lastIndexOf(close, end - 1)) {
    try {
      return JSON.parse(text.slice(start, end + 1)) as T;
    } catch {
      /* shorter */
    }
  }
  throw new Error("the model's JSON did not parse");
}
