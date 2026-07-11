import { describe, expect, it } from "vitest";
import { projectConfig, ProjectConfig } from "../src/config/index.ts";
import * as dataSources from "../src/data-sources/index.ts";
import * as normalization from "../src/normalization/index.ts";
import * as provenance from "../src/provenance/index.ts";
import * as validation from "../src/validation/index.ts";

describe("project configuration", () => {
  it("is readable and parses under the ProjectConfig schema", () => {
    expect(() => ProjectConfig.parse(projectConfig)).not.toThrow();
  });

  it("identifies the project as azur-lane-advisor", () => {
    expect(projectConfig.name).toBe("azur-lane-advisor");
  });

  it("declares the current phase as data-foundation", () => {
    expect(projectConfig.phase).toBe("data-foundation");
  });

  it("has a non-empty semantic version string", () => {
    expect(projectConfig.version).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe("domain boundary modules", () => {
  it("expose no runtime members during the data-foundation phase", () => {
    for (const [name, mod] of Object.entries({
      "data-sources": dataSources,
      normalization,
      provenance,
      validation,
    })) {
      const ownKeys = Object.keys(mod).filter((k) => k !== "default");
      expect(ownKeys, `${name} must not expose domain members yet`).toEqual([]);
    }
  });
});
