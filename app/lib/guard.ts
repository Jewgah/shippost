import { NextResponse } from "next/server";
import { brandArg, brandFromRequest, getBrand, isNotPlanned, type Brand } from "./brands";
import { CHANNEL_LABEL, type Channel } from "./channelMeta";

/**
 * Blocks drive-by cross-site requests (CSRF) to mutating routes.
 *
 * Modern browsers always send `Sec-Fetch-Site`, and a cross-origin page CANNOT
 * forge it to "same-origin" — so this stops a malicious page the user visits from
 * POSTing to localhost. Non-browser clients (curl, no header) don't send it and
 * aren't a CSRF vector, so we allow when the header is absent. We also allow
 * "none" (user typed the URL / bookmark).
 *
 * Returns a 403 NextResponse to short-circuit, or null to proceed.
 */
export function blockCrossSite(req: Request): NextResponse | null {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") {
    return NextResponse.json({ error: "forbidden (cross-site request)" }, { status: 403 });
  }
  return null;
}

/**
 * Another project than the main one is selected (lib/brands.ts): routes that only know the main
 * project's files answer 409 instead of silently acting on the main project. Null to proceed.
 */
export function refuseOtherProject(req: Request): NextResponse | null {
  if (!brandArg(req)) return null;
  return NextResponse.json({ error: "not available for this project yet: switch the Project picker to the main project" }, { status: 409 });
}

/**
 * The selected project's socials are run by someone else (`managedBy` in brands.json): it is
 * tracked here, never posted from here. Every queue action answers 409 naming who manages it. Null to proceed.
 */
export function refuseManaged(req: Request): NextResponse | null {
  return refuseManagedBrand(getBrand(brandFromRequest(req)));
}

/** refuseManaged for a project named in the body rather than the cookie (app/api/assist). */
export function refuseManagedBrand(brand: Brand | null): NextResponse | null {
  if (!brand?.managedBy) return null;
  return NextResponse.json(
    { error: `${brand.name}'s socials are managed by ${brand.managedBy}: this project is tracked here, never posted from here` },
    { status: 409 }
  );
}

/**
 * The selected project will never have this social (`notPlanned` in brands.json, set on the Projects
 * page): nothing is queued, approved or posted for it. Answers 409 naming the reason. Null to proceed.
 */
export function refuseNotPlanned(req: Request, channel: Channel): NextResponse | null {
  return refuseNotPlannedBrand(getBrand(brandFromRequest(req)), channel);
}

/** refuseNotPlanned for a project named in the body rather than the cookie (app/api/assist). */
export function refuseNotPlannedBrand(brand: Brand | null, channel: Channel): NextResponse | null {
  if (!isNotPlanned(brand, channel)) return null;
  return NextResponse.json(
    { error: `${CHANNEL_LABEL[channel]} is not planned for ${brand!.name}: plan it again on the Projects page first` },
    { status: 409 }
  );
}
