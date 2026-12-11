"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { STATUS_PILL, statusLabel, type AccountStatus } from "./AccountsTable";

// Settings, "Projects and accounts": the projects of ~/.shippost/brands.json (lib/brands.ts) and,
// per social, whether its keys are there and checked. Key values never reach this page: the API
// answers with a status, public ids and the keys file's path only. Each social's public fields
// (profile address, login email, created, ...) are typed here and saved with PATCH /api/brands.

interface Account {
  status: AccountStatus;
  created: boolean;
  keysFile: string;
  handle?: string;
  pageId?: string;
  instagramId?: string;
  username?: string;
  url?: string;
  loginEmail?: string;
  sharedFrom?: string;
  as?: string;
  canCheck: boolean;
}
interface BrandRow {
  id: string;
  name: string;
  kind: string;
  siteUrl: string;
  repos: string[];
  isDefault: boolean;
  managedBy?: string;
  accounts: Record<string, Account>;
}

const SOCIALS: { id: string; label: string }[] = [
  { id: "linkedin", label: "LinkedIn" },
  { id: "x", label: "X" },
  { id: "facebook", label: "Facebook" },
  { id: "instagram", label: "Instagram" },
  { id: "reddit", label: "Reddit" },
  { id: "tiktok", label: "TikTok" },
];
const KINDS = [
  { id: "portfolio", label: "Portfolio: what you built, across all postable repos" },
  { id: "product", label: "Product: one app, from its own repos only" },
  { id: "personal", label: "Personal: first-person posts" },
];

function statusLine(a: Account): string {
  if (a.status === "connected") return `connected as ${a.as ?? (a.handle ? `@${a.handle.replace(/^@/, "")}` : "this account")}`;
  return statusLabel(a);
}

/** The social's own id field, beside the handle. */
const ID_FIELD: Record<string, { key: "pageId" | "instagramId" | "username"; label: string } | undefined> = {
  facebook: { key: "pageId", label: "Page id" },
  instagram: { key: "instagramId", label: "Instagram account id" },
  reddit: { key: "username", label: "Username" },
};

function connectSteps(social: string, a: Account, isDefault: boolean): string {
  if (social === "x")
    return `Create an app at console.x.com (type Web App or Automated App, Read and write, callback URL http://127.0.0.1:8723/callback), save its {"clientId", "clientSecret"} in ${a.keysFile} (chmod 600), run ${isDefault ? "" : `SHIPPOST_X_KEYS=${a.keysFile} `}node app/scripts/x-auth.mjs once, then click Check. An older app's four OAuth 1.0a keys {"apiKey", "apiSecret", "accessToken", "accessSecret"} still work.`;
  if (social === "linkedin" && isDefault)
    return "This project posts through your LinkedIn browser session: open the queue in the top bar and use Connect LinkedIn there.";
  if (social === "tiktok") return "TikTok is posted by hand: approve a post in the TikTok queue, use Post by hand, then Mark as posted. There are no keys to connect.";
  return `Posting to ${SOCIALS.find((s) => s.id === social)?.label ?? social} for this project arrives with its poster. Its keys will go in ${a.keysFile}.`;
}


const btn =
  "cursor-pointer rounded-full border border-border px-3 py-1 text-xs font-medium text-fg transition hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50";
const input =
  "w-full rounded-lg border border-border bg-bg px-3 py-2 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent";

async function send(method: string, body?: unknown, query = ""): Promise<{ ok: boolean; error?: string; message?: string }> {
  try {
    const r = await fetch(`/api/brands${query}`, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const j = await r.json().catch(() => ({}));
    return { ok: r.ok, error: j.error, message: j.message };
  } catch {
    return { ok: false, error: "the app did not answer" };
  }
}

export default function BrandsPanel({ repos }: { repos: string[] }) {
  const router = useRouter();
  const [brands, setBrands] = useState<BrandRow[] | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/brands", { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setBrands(j.brands);
    } catch (e) {
      setError(`Could not load the projects: ${(e as Error).message}`);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  // The Projects dashboard's "no account yet" links land here as #acc-<project>-<social>: once the
  // projects are in, open that account form and bring it into view.
  const loaded = brands !== null;
  useEffect(() => {
    if (!loaded) return;
    let id = "";
    try {
      id = decodeURIComponent(window.location.hash.slice(1));
    } catch {
      return; // a malformed hash: nothing to open
    }
    if (!id.startsWith("acc-")) return;
    const el = document.getElementById(id);
    if (el instanceof HTMLDetailsElement) {
      el.open = true;
      el.scrollIntoView({ block: "center" });
    }
  }, [loaded]);

  const after = async (res: { ok: boolean; error?: string }) => {
    setError(res.ok ? "" : res.error || "that did not work");
    if (res.ok) {
      await load();
      router.refresh(); // the top bar's Project picker
    }
    return res.ok;
  };

  const setManagedBy = async (b: BrandRow) => {
    const who = prompt("Who runs this project's socials? Leave empty if you do. A managed project is tracked here, never posted from here.", b.managedBy ?? "");
    if (who === null || who.trim() === (b.managedBy ?? "")) return;
    setBusy(`managed-${b.id}`);
    await after(await send("PATCH", { id: b.id, managedBy: who.trim() }));
    setBusy("");
  };
  const rename = async (b: BrandRow) => {
    const name = prompt("New name for this project", b.name);
    if (name === null || name.trim() === b.name) return;
    setBusy(`rename-${b.id}`);
    await after(await send("PATCH", { id: b.id, name }));
    setBusy("");
  };
  const remove = async (b: BrandRow) => {
    if (!confirm(`Remove the project "${b.name}"? Its drafts and keys stay on disk.`)) return;
    setBusy(`remove-${b.id}`);
    await after(await send("DELETE", undefined, `?id=${encodeURIComponent(b.id)}`));
    setBusy("");
  };
  const check = async (b: BrandRow, social: string) => {
    const key = `${b.id}/${social}`;
    setBusy(`check-${key}`);
    const res = await send("POST", { action: "check", id: b.id, channel: social });
    setNote((n) => ({ ...n, [key]: res.message || res.error || (res.ok ? "keys work" : "the check failed") }));
    await load();
    setBusy("");
  };

  return (
    <div className="space-y-4">
      {error && (
        <p role="alert" className="rounded-lg border border-red-500/40 p-3 text-sm text-red-500">
          {error}
        </p>
      )}
      {!brands && !error && <p className="text-sm text-muted">Loading the projects...</p>}
      <p className="text-xs text-muted">
        <Link href="/accounts" className="cursor-pointer text-accent underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          All accounts
        </Link>
        : every social of every project in one table.
      </p>
      {brands?.map((b) => (
        <div key={b.id} className="rounded-xl border border-border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-semibold text-fg">
                {b.name}
                {b.isDefault && <span className="ml-2 rounded-full border border-border px-2 py-0.5 text-[10px] font-medium text-muted">main</span>}
                {b.managedBy && (
                  <span className="ml-2 rounded-full border border-amber-500/40 px-2 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                    managed by {b.managedBy}
                  </span>
                )}
              </p>
              <p className="break-all font-mono text-xs text-muted">
                {b.id} · {b.kind}
                {b.siteUrl ? ` · ${b.siteUrl}` : ""}
                {b.kind === "product" ? ` · ${b.repos.length} repo${b.repos.length === 1 ? "" : "s"}` : ""}
              </p>
            </div>
            <div className="flex gap-2">
              <button type="button" className={btn} disabled={busy !== ""} onClick={() => rename(b)}>
                Rename
              </button>
              <button type="button" className={btn} disabled={busy !== ""} onClick={() => setManagedBy(b)}>
                Managed by
              </button>
              {!b.isDefault && (
                <button type="button" className={btn} disabled={busy !== ""} onClick={() => remove(b)}>
                  Remove
                </button>
              )}
            </div>
          </div>
          <ul className="mt-3 divide-y divide-border">
            {SOCIALS.map((s) => {
              const a = b.accounts[s.id];
              if (!a) return null;
              const key = `${b.id}/${s.id}`;
              return (
                <li key={s.id} className="py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm">
                      <span className="w-20 font-medium text-fg">{s.label}</span>
                      <span className={`rounded-full border px-2 py-0.5 text-xs ${STATUS_PILL[a.status]}`}>
                        {a.sharedFrom ? `personal account of ${brands.find((o) => o.id === a.sharedFrom)?.name ?? a.sharedFrom}` : statusLine(a)}
                      </span>
                    </div>
                    {a.canCheck && (
                      <button type="button" className={btn} disabled={busy !== "" || a.status === "missing" || a.status === "created"} onClick={() => check(b, s.id)}>
                        {busy === `check-${key}` ? "Checking..." : "Check"}
                      </button>
                    )}
                  </div>
                  {note[key] && <p className="mt-1 text-xs text-muted">{note[key]}</p>}
                  <AccountForm brand={b} social={s.id} account={a} others={brands.filter((o) => o.id !== b.id)} onSaved={after} />
                  {a.status !== "connected" && (
                    <details className="mt-1 text-xs text-muted">
                      <summary className="cursor-pointer select-none hover:text-fg">How to connect</summary>
                      <p className="mt-1">{connectSteps(s.id, a, b.isDefault)}</p>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      <AddBrand repos={repos} onAdded={after} />
    </div>
  );
}

/** One social's public fields for one project. Empty clears a field. Never a password or a key. */
export function AccountForm({
  brand,
  social,
  account,
  others,
  onSaved,
}: {
  brand: { id: string };
  social: string;
  account: Account;
  others: { id: string; name: string }[];
  onSaved: (r: { ok: boolean; error?: string }) => Promise<boolean>;
}) {
  const idField = ID_FIELD[social];
  const initial = () => ({
    created: account.created,
    handle: account.handle ?? "",
    idValue: idField ? (account[idField.key] ?? "") : "",
    url: account.url ?? "",
    loginEmail: account.loginEmail ?? "",
    sharedFrom: account.sharedFrom ?? "",
  });
  const [f, setF] = useState(initial);
  const [saving, setSaving] = useState(false);
  const fid = `acc-${brand.id}-${social}`;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const fields: Record<string, unknown> = { created: f.created, handle: f.handle, url: f.url, loginEmail: f.loginEmail, sharedFrom: f.sharedFrom };
    if (idField) fields[idField.key] = f.idValue;
    await onSaved(await send("PATCH", { id: brand.id, channel: social, account: fields }));
    setSaving(false);
  };

  return (
    <details id={fid} className="mt-1 scroll-mt-24 text-xs text-muted">
      <summary className="cursor-pointer select-none hover:text-fg">Account details</summary>
      <form onSubmit={submit} className="mt-2 grid gap-3 sm:grid-cols-2">
        <label className="flex cursor-pointer items-center gap-2 sm:col-span-2">
          <input type="checkbox" className="h-4 w-4 cursor-pointer" checked={f.created} onChange={(e) => setF({ ...f, created: e.target.checked })} />
          <span>The account exists on this social (keys connected or not)</span>
        </label>
        <label htmlFor={`${fid}-handle`} className="space-y-1">
          <span>Handle</span>
          <input id={`${fid}-handle`} className={input} value={f.handle} onChange={(e) => setF({ ...f, handle: e.target.value })} maxLength={200} />
        </label>
        {idField && (
          <label htmlFor={`${fid}-id`} className="space-y-1">
            <span>{idField.label}</span>
            <input id={`${fid}-id`} className={`${input} font-mono`} value={f.idValue} onChange={(e) => setF({ ...f, idValue: e.target.value })} maxLength={200} />
          </label>
        )}
        <label htmlFor={`${fid}-url`} className="space-y-1">
          <span>Profile address</span>
          <input id={`${fid}-url`} className={input} type="url" placeholder="https://" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} maxLength={200} />
        </label>
        <label htmlFor={`${fid}-email`} className="space-y-1">
          <span>Login email (stays on this machine)</span>
          <input id={`${fid}-email`} className={input} type="email" autoComplete="off" value={f.loginEmail} onChange={(e) => setF({ ...f, loginEmail: e.target.value })} maxLength={200} />
        </label>
        <label htmlFor={`${fid}-shared`} className="space-y-1 sm:col-span-2">
          <span>Uses the account of another project (for example your personal Reddit)</span>
          <select id={`${fid}-shared`} className={`${input} cursor-pointer`} value={f.sharedFrom} onChange={(e) => setF({ ...f, sharedFrom: e.target.value })}>
            <option value="">No, its own account</option>
            {others.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
        <div className="sm:col-span-2">
          <button type="submit" className={btn} disabled={saving}>
            {saving ? "Saving..." : "Save account"}
          </button>
        </div>
      </form>
    </details>
  );
}

function AddBrand({ repos, onAdded }: { repos: string[]; onAdded: (r: { ok: boolean; error?: string }) => Promise<boolean> }) {
  const [name, setName] = useState("");
  const [id, setId] = useState("");
  const [kind, setKind] = useState("product");
  const [siteUrl, setSiteUrl] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const ok = await onAdded(await send("POST", { id, name, kind, siteUrl, repos: kind === "product" ? picked : [] }));
    setSaving(false);
    if (ok) {
      setName("");
      setId("");
      setSiteUrl("");
      setPicked([]);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-3 rounded-xl border border-dashed border-border p-4">
      <p className="text-sm font-semibold text-fg">Add a project</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-xs text-muted">
          <span>Name</span>
          <input className={input} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
        </label>
        <label className="space-y-1 text-xs text-muted">
          <span>Id (a-z, 0-9 and -, used for its folders)</span>
          <input className={`${input} font-mono`} value={id} onChange={(e) => setId(e.target.value)} pattern="[a-z0-9-]{1,40}" maxLength={40} required />
        </label>
        <label className="space-y-1 text-xs text-muted">
          <span>Kind</span>
          <select className={`${input} cursor-pointer`} value={kind} onChange={(e) => setKind(e.target.value)}>
            {KINDS.map((k) => (
              <option key={k.id} value={k.id}>
                {k.label}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-xs text-muted">
          <span>Site (optional)</span>
          <input className={input} value={siteUrl} onChange={(e) => setSiteUrl(e.target.value)} type="url" placeholder="https://" />
        </label>
      </div>
      {kind === "product" && (
        <fieldset className="space-y-1 text-xs text-muted">
          <legend>Its repos (from your postable list)</legend>
          {repos.length === 0 && <p>No postable repo yet: add one from the generate panel first.</p>}
          {repos.map((r) => (
            <label key={r} className="flex cursor-pointer items-center gap-2 break-all font-mono">
              <input
                type="checkbox"
                className="cursor-pointer"
                checked={picked.includes(r)}
                onChange={(e) => setPicked((p) => (e.target.checked ? [...p, r] : p.filter((x) => x !== r)))}
              />
              {r}
            </label>
          ))}
        </fieldset>
      )}
      <button type="submit" className={btn} disabled={saving}>
        {saving ? "Adding..." : "Add project"}
      </button>
    </form>
  );
}
