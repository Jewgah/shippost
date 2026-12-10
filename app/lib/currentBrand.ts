import "server-only";
import { cookies } from "next/headers";
import { BRAND_COOKIE, brandFromCookieValue, isDefaultBrand } from "./brands";

/** The project the browser picked in the top bar (server components only; route handlers use brandFromRequest). */
export async function currentBrandId(): Promise<string> {
  let value: string | undefined;
  try {
    value = (await cookies()).get(BRAND_COOKIE)?.value;
  } catch {
    // Rendered outside a request (a test calling the page directly): no cookie, the main project.
  }
  return brandFromCookieValue(value);
}

/** The brand argument for the path helpers: undefined for the default project, so its calls stay exactly as before. */
export async function currentBrandArg(): Promise<string | undefined> {
  const id = await currentBrandId();
  return isDefaultBrand(id) ? undefined : id;
}
