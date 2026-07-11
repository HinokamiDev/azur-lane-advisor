import { z } from "zod";

export const ProjectPhase = z.enum([
  "data-foundation",
  "data-integration",
  "normalization",
  "account-model",
  "recommendation",
  "interface",
]);
export type ProjectPhase = z.infer<typeof ProjectPhase>;

export const ProjectConfig = z.object({
  name: z.literal("azur-lane-advisor"),
  version: z.string().min(1),
  phase: ProjectPhase,
});
export type ProjectConfig = z.infer<typeof ProjectConfig>;

export const projectConfig: ProjectConfig = ProjectConfig.parse({
  name: "azur-lane-advisor",
  version: "0.1.0",
  phase: "data-integration",
});
