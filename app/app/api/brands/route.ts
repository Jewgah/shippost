import { NextResponse } from "next/server";
import path from "node:path";
import { blockCrossSite } from "@/lib/guard";
import {
  accountsView,
  CHECKABLE,
  addBrand,
  brandFromRequest,
  defaultBrandId,
  getBrand,
  isAccountChannel,
  isBrandId,
  keysFileFor,
  listBrands,
  recordCheck,
  removeBrand,
  setPlanned,
  updateAccount,
  updateBrand,
  upsertCampaign,
  type MutationResult,
} from "@/lib/brands";
import { brandHasQueued } from "@/lib/linkedinQueue";
import { listAllowlist } from "@/lib/projects";
import { runPosterCheck } from "@/lib/accountCheck";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Projects ("brands" in code, lib/brands.ts) and their social accounts.
//  - GET lists every project with its five account lines (status, public ids, keys file path).
//    It only reads: it never creates brands.json and never starts a process.
//  - POST {id, name, kind, siteUrl?, repos?} adds a project; POST {action: "check", id, channel}
//    runs that social's poster with --check against the project's keys file and records the result;
//  - PATCH {id, name?, siteUrl?, repos?, managedBy?} renames or edits; PATCH {id, channel, account}
//    sets or clears one social's public fields (lib/brands.ts updateAccount, never keysFile);
//    PATCH {id, campaign: {name, status, budget, currency, endsOn?, url?}} adds an ad campaign or
//    updates the one with the same name (lib/brands.ts upsertCampaign), until SP-ADS reads them from Meta;
//    PATCH {id, channel, planned: false} marks a social the project will never have as not planned
//    (409 when it already has an account or a keys file), {planned: true} plans it again (lib/brands.ts setPlanned);
//    DELETE ?id= removes (not the main one, and not while it has posts queued). Its drafts and keys stay on disk.
// Key values never appear in a response: posters print a handle, the registry holds public ids only.
// The login email is not public: a GET from another site gets the list without it.

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });
const answer = (r: MutationResult) => (r.ok ? NextResponse.json({ ok: true, ...(r.brand ? { brand: r.brand } : {}) }) : bad(r.error, r.status));

/** Only allowlisted repos are kept: the allowlist stays the sole set of repos ever mined. */
function cleanRepos(v: unknown): string[] | undefined | null {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.some((p) => typeof p !== "string")) return null;
  const allowed = new Set(listAllowlist());
  return [...new Set((v as string[]).map((p) => path.resolve(p)).filter((p) => allowed.has(p)))];
}

/** A brand's account lines with every login email taken out. */
function withoutLoginEmails(accounts: ReturnType<typeof accountsView>) {
  return Object.fromEntries(Object.entries(accounts).map(([ch, { loginEmail: _hidden, ...rest }]) => [ch, rest]));
}

export async function GET(req: Request) {
  const def = defaultBrandId();
  const crossSite = blockCrossSite(req) !== null;
  return NextResponse.json({
    brands: listBrands().map((b) => {
      const view = accountsView(b);
      return { ...b, isDefault: b.id === def, accounts: crossSite ? withoutLoginEmails(view) : view };
    }),
    selected: brandFromRequest(req),
  });
}

async function body(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const b = await req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function POST(req: Request) {
  const blocked = blockCrossSite(req);
  if (blocked) return blocked;
  const b = await body(req);
  if (!b) return bad("invalid JSON body");
  if (b.action === "check") return check(b);
  if (b.action !== undefined) return bad("unknown action");
  const repos = cleanRepos(b.repos);
  if (repos === null) return bad("repos must be a list of paths");
  return answer(addBrand({ id: b.id, name: b.name, kind: b.kind, siteUrl: b.siteUrl, repos }));
}

export async function PATCH(req: Request) {
  const blocked = blockCrossSite(req);
  if (blocked) return blocked;
  const b = await body(req);
  if (!b) return bad("invalid JSON body");
  if (b.campaign !== undefined) {
    if (["channel", "account", "planned", "name", "siteUrl", "repos", "managedBy"].some((k) => b[k] !== undefined)) return bad("change a campaign on its own, not with other fields");
    return answer(upsertCampaign({ id: b.id, campaign: b.campaign }));
  }
  if (b.planned !== undefined) {
    if (["account", "name", "siteUrl", "repos", "managedBy"].some((k) => b[k] !== undefined)) return bad("change whether a social is planned on its own, not with other fields");
    return answer(setPlanned({ id: b.id, channel: b.channel, planned: b.planned }));
  }
  if (b.channel !== undefined || b.account !== undefined) {
    if (["name", "siteUrl", "repos", "managedBy"].some((k) => b[k] !== undefined)) return bad("change a project or one of its accounts, not both at once");
    return answer(updateAccount({ id: b.id, channel: b.channel, account: b.account }));
  }
  const repos = cleanRepos(b.repos);
  if (repos === null) return bad("repos must be a list of paths");
  return answer(updateBrand({ id: b.id, name: b.name, siteUrl: b.siteUrl, repos, managedBy: b.managedBy }));
}

export async function DELETE(req: Request) {
  const blocked = blockCrossSite(req);
  if (blocked) return blocked;
  return answer(removeBrand(new URL(req.url).searchParams.get("id"), brandHasQueued));
}

async function check(b: Record<string, unknown>) {
  if (!isBrandId(b.id) || !getBrand(b.id)) return bad("no such project", 404);
  if (!isAccountChannel(b.channel)) return bad("unknown social");
  if (!CHECKABLE.includes(b.channel)) return bad(`no check for ${b.channel} yet: it arrives with its poster`);
  const r = await runPosterCheck(b.channel, keysFileFor(b.id, b.channel));
  recordCheck(b.id, b.channel, { ok: r.ok, at: Date.now(), ...(r.as ? { as: r.as } : {}) });
  return NextResponse.json({ ok: r.ok, message: r.message }, { status: r.ok ? 200 : 502 });
}
