import "@/styles/globals.css";
import type { Metadata } from "next";
import TopBar from "@/components/TopBar";
import AuroraBackground from "@/components/AuroraBackground";
import { loadConfig } from "@/lib/config";
import { effectiveLogoPath, uploadedAvatarPath } from "@/lib/settings";
import { defaultBrandId, listBrands } from "@/lib/brands";
import { currentBrandId } from "@/lib/currentBrand";

export const metadata: Metadata = {
  title: "shippost",
  description: "Pick and publish your AI-drafted LinkedIn posts",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  let theme = "neutral";
  let brandName = "";
  let who = { hasLogo: false, authorName: "", hasAvatar: false };
  let brands: { id: string; name: string }[] = [];
  let brand = "";
  try {
    const c = loadConfig();
    theme = c.app.theme || "neutral";
    brandName = c.brand.name || "";
    // Not getStatus(): that reads every draft, and the layout runs on every page.
    who = { hasLogo: Boolean(effectiveLogoPath()), authorName: c.author.name, hasAvatar: Boolean(uploadedAvatarPath()) };
    brands = listBrands().map(({ id, name }) => ({ id, name }));
    // A hand-written registry without the main project still offers the way back to it.
    if (!brands.some((x) => x.id === defaultBrandId())) brands.unshift({ id: defaultBrandId(), name: c.brand.name });
    brand = await currentBrandId();
  } catch {
    /* config missing — fall back to defaults */
  }

  return (
    <html lang="en" data-theme={theme} suppressHydrationWarning>
      <head>
        {/* apply saved theme before paint to avoid a flash */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "try{var t=localStorage.getItem('shippost-theme');if(t)document.documentElement.dataset.theme=t;}catch(e){}",
          }}
        />
      </head>
      <body>
        <AuroraBackground />
        <TopBar brandName={brandName} {...who} brands={brands} brand={brand} />
        <main className="relative z-10 w-full px-6 lg:px-10 py-8">{children}</main>
        <footer className="relative z-10 w-full px-6 lg:px-10 pb-10 text-center text-xs text-muted">
          crafted with <span aria-label="love">❤️</span> by{" "}
          <a
            href="https://hakolkal.com"
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-fg underline-offset-2 transition hover:text-accent hover:underline"
          >
            HakolKal
          </a>
        </footer>
      </body>
    </html>
  );
}
