import type { ProviderInfo } from "../schemas.ts";

/**
 * Provider metadata, including the license status of the IMAGES each one points
 * at — as currently documented in THIRD_PARTY_NOTICES.md and
 * docs/asset-capability-audit.md.
 *
 * Both providers are `license-not-found`. Neither may be described as granting
 * redistribution rights. Resolving a URL is not a claim of ownership over, or a
 * right to redistribute, the image it points to.
 */
export const PROVIDERS: readonly ProviderInfo[] = [
  {
    id: "lycoris-images",
    name: "iujab/azurlane-images (referenced by @lycoristech/azurapi)",
    upstreamUrl: "https://github.com/iujab/azurlane-images",
    supports: ["ship-thumbnail", "ship-painting"],
    licenseStatus: "license-not-found",
    licenseNote:
      "The @lycoristech/azurapi PACKAGE is GPL-3.0, but the images it links to live in the separate " +
      "iujab/azurlane-images repository, which has no license file. The package's GPL does not extend " +
      "to the artwork. No redistribution right has been established.",
    priority: 0,
  },
  {
    id: "fernando",
    name: "Fernando2603/AzurLane",
    upstreamUrl: "https://github.com/Fernando2603/AzurLane",
    supports: ["ship-painting", "skill-icon", "equipment-icon"],
    licenseStatus: "license-not-found",
    licenseNote:
      "Fernando2603/AzurLane has no identifiable license. No redistribution right has been established.",
    priority: 1,
  },
] as const;

export function providerById(id: string): ProviderInfo | null {
  return PROVIDERS.find((p) => p.id === id) ?? null;
}

/** Candidate ordering across the catalog and the resolver. */
export function providerPriority(id: string): number {
  return providerById(id)?.priority ?? Number.MAX_SAFE_INTEGER;
}
