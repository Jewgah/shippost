import { NextResponse } from "next/server";
import { recordPick } from "@/lib/voice";
import { blockCrossSite } from "@/lib/guard";
import { isDraftId } from "@/lib/draftId";
import { resolveChannel } from "@/lib/channel";
import { brandArg, brandFromRequest, getBrand } from "@/lib/brands";
import { loadConfig } from "@/lib/config";
import { accountName, appendLedger } from "@/lib/ledger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const blocked = blockCrossSite(req);
  if (blocked) return blocked;
  try {
    const b = await req.json();
    const channel = resolveChannel(b?.channel);
    if (!channel) return NextResponse.json({ error: "unknown channel" }, { status: 400 });
    if (!b?.date || typeof b?.option !== "number" || !b?.companyPost) {
      return NextResponse.json({ error: "date, option, companyPost required" }, { status: 400 });
    }
    // Same shape check as /api/reject and /api/edit — the date is the exact-id join key for
    // cadence + posted badges, so garbage here would silently corrupt the picks log.
    if (!isDraftId(b.date)) {
      return NextResponse.json({ error: "invalid draft id" }, { status: 400 });
    }
    recordPick({
      date: b.date,
      option: b.option,
      pillar: b.pillar ?? "",
      topic: b.topic ?? "",
      companyPost: b.companyPost,
      repostCaption: b.repostCaption,
      channel,
      brand: brandArg(req),
    });
    // "I posted this" is a post sent by hand: one ledger line (no post id, no cost). appendLedger
    // skips a post the ledger already holds (same channel, draft and option) and never throws.
    const brand = brandFromRequest(req);
    appendLedger(loadConfig().resolved.draftsDir, {
      at: new Date().toISOString(),
      brand,
      channel,
      account: accountName(getBrand(brand)?.accounts[channel]),
      postId: "",
      url: "",
      draft: b.date,
      option: b.option,
      kind: "text",
      cost: null,
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: String((e as Error).message) }, { status: 500 });
  }
}
