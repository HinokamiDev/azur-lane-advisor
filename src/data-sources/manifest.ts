import { z } from "zod";

export const SourceStatus = z.enum([
  "installed",
  "updated",
  "unchanged",
  "skipped",
  "failed",
]);
export type SourceStatus = z.infer<typeof SourceStatus>;

export const SourceCategory = z.enum([
  "runtime-library",
  "source-repo",
  "normalized-dataset",
  "raw-game-data",
  "parsed-data-and-assets",
]);

export const CloneStrategy = z.enum([
  "npm-package",
  "shallow-partial",
  "shallow-partial-sparse",
]);

const CommitSha = z
  .string()
  .regex(/^[0-9a-f]{40}$/, "commit must be a 40-char lowercase hex SHA-1");

export const SourceManifestEntry = z.object({
  name: z.string().min(1),
  category: SourceCategory,
  url: z.string().url().nullable(),
  localPath: z.string().nullable(),
  required: z.boolean(),
  status: SourceStatus,
  branch: z.string().nullable(),
  resolvedCommit: CommitSha.nullable(),
  retrievedAt: z.string().datetime().nullable(),
  cloneStrategy: CloneStrategy,
  sparsePaths: z.array(z.string()).nullable(),
  diskSizeBytes: z.number().int().nonnegative().nullable(),
  packageName: z.string().nullable(),
  packageVersion: z.string().nullable(),
  notes: z.string(),
});
export type SourceManifestEntry = z.infer<typeof SourceManifestEntry>;

export const UpstreamSourcesManifest = z.object({
  version: z.literal(1),
  generatedAt: z.string().datetime(),
  sources: z.array(SourceManifestEntry),
});
export type UpstreamSourcesManifest = z.infer<typeof UpstreamSourcesManifest>;
