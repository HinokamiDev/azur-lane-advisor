# Third-Party Notices

This file records the licensing status of everything Azur Lane Advisor depends
on. Each entry states what was actually verified — the package metadata and
license files present locally at the pinned versions and commits — not what a
project is assumed or reputed to use.

Three categories are kept strictly separate:

1. **Our application source code** — GPL-3.0-only (see [`LICENSE`](LICENSE)).
2. **Third-party software and data** — the npm dependencies and upstream data
   repositories listed below, each under its own license.
3. **Azur Lane game assets and intellectual property** — not ours, not covered
   by our license, and not relicensed by this project. See
   [Azur Lane intellectual property](#3-azur-lane-intellectual-property).

---

## 1. Our application source code

Everything authored in this repository — `src/`, `scripts/`, `tests/`,
`docs/`, `schemas/`, and the project configuration files — is licensed under
**GPL-3.0-only**.

GPL-3.0-only is not merely a preference here. `@lycoristech/azurapi` is a GPL
runtime dependency that our code imports directly, so a copyleft license for
the combined work is the compatible choice.

---

## 2. Third-party software and data

### 2.1 Runtime npm dependencies

| Package | Version | License | License file present | Distributed with our source? |
|---|---|---|---|---|
| [`@lycoristech/azurapi`](https://github.com/iujab/Lycoris-AzurAPI) | 0.1.0 | GPL-3.0 — see note below | yes (`LICENSE`, verbatim GPL-3.0 text) | no — installed from npm |
| [`zod`](https://github.com/colinhacks/zod) | 4.4.3 | MIT | yes (`LICENSE`) | no — installed from npm |
| [`react`](https://github.com/facebook/react) | 19.2.7 | MIT | yes (`LICENSE`) | no in-repo; **bundled into the web build** |
| [`react-dom`](https://github.com/facebook/react) | 19.2.7 | MIT | yes (`LICENSE`) | no in-repo; **bundled into the web build** |

**`@lycoristech/azurapi`** — Copyright (c) iujab. Used as the runtime ship
database (`src/normalization/loaders.ts`) and as one of the normalization
sources. Its `package.json` declares `"license": "GPL-3.0"`, and the package
ships the verbatim GNU GPL v3 text. `GPL-3.0` is a deprecated SPDX identifier
that does not distinguish *only* from *or-later*, and the project's source
files carry no per-file "or (at your option) any later version" notice, so the
**only-vs-or-later distinction is ambiguous**. This does not affect us: under
either reading, distributing our combined work under GPL-3.0-only is
permitted.

Its README states it is an unofficial, non-commercial, community-maintained
fan project, not affiliated with Manjuu, Yongshi, or Yostar.

> **The GPL covers the package, not the artwork it links to.** Ship data from
> this package contains image URLs pointing at
> <https://github.com/iujab/azurlane-images>, a **separate** repository that is
> not a dependency of this project, is not cloned by it, and is not listed in
> `data/manifests/upstream-sources.json`. That repository has **no license
> file** on its default branch (`LICENSE`, `LICENSE.md`, `LICENSE.txt`, and
> `COPYING` all return HTTP 404). **No license grant has been identified for
> those images, and the GPL-3.0 of `@lycoristech/azurapi` does not extend to
> them.** We do not fetch, cache, or redistribute them. See
> [`docs/asset-capability-audit.md`](docs/asset-capability-audit.md).

**`zod`** — Copyright (c) 2025 Colin McDonnell. Used for schema validation
throughout `src/`.

**`react`** and **`react-dom`** — Copyright (c) Meta Platforms, Inc. and
affiliates. MIT. Used for the read-only ship-catalog web UI under `web/`. MIT is
GPL-3.0-compatible, so the combined work remains distributable under
GPL-3.0-only. These are the only runtime dependencies compiled into the
production web bundle (`web/dist/`, which is gitignored and not committed); if
that bundle is ever distributed, their MIT notices must be preserved with it.

### 2.2 Development npm dependencies

Build- and test-time only. None of these are linked into or redistributed with
our source.

| Package | Version | License | License file present |
|---|---|---|---|
| [`typescript`](https://github.com/microsoft/TypeScript) | 7.0.2 | Apache-2.0 | yes (`LICENSE` + `NOTICE.txt`) |
| [`vitest`](https://github.com/vitest-dev/vitest) | 4.1.10 | MIT | yes (`LICENSE.md`) |
| [`tsx`](https://github.com/privatenumber/tsx) | 4.23.0 | MIT | yes (`LICENSE`) |
| [`@types/node`](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/node) | 26.1.1 | MIT | yes (`LICENSE`) |
| [`vite`](https://github.com/vitejs/vite) | 8.1.4 | MIT | yes (`LICENSE.md`) |
| [`@vitejs/plugin-react`](https://github.com/vitejs/vite-plugin-react) | 6.0.3 | MIT | yes (`LICENSE`) |
| [`@types/react`](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/react) | 19.2.17 | MIT | yes (`LICENSE`) |
| [`@types/react-dom`](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/react-dom) | 19.2.3 | MIT | yes (`LICENSE`) |

- `typescript` — Copyright (c) Microsoft Corporation. Apache-2.0 requires that
  its `LICENSE` and `NOTICE.txt` be preserved in any redistribution of the
  package. We do not redistribute it; it is fetched from npm.
- `vitest` — Copyright (c) 2021-Present VoidZero Inc. and Vitest contributors.
- `tsx` — Copyright (c) Hiroki Osame.
- `@types/node` — Copyright (c) Microsoft Corporation, via DefinitelyTyped.
- `vite` — Copyright (c) 2019-present, VoidZero Inc. and Vite contributors.
  Build tool for the `web/` UI; not shipped in the bundle.
- `@vitejs/plugin-react` — Copyright (c) 2019-present, Yuxi (Evan) You and Vite
  contributors.
- `@types/react`, `@types/react-dom` — Copyright (c) Microsoft Corporation, via
  DefinitelyTyped. Types only; erased at build time.

### 2.3 Upstream data sources

These are cloned into `external/` by `npm run data:bootstrap`. **`external/` is
gitignored — none of these repositories' files are committed to or distributed
with this repository.** They are fetched on each user's own machine, and
`npm run data:sync` reads them to generate `data/generated/master/` (also
gitignored).

Pinned commits are recorded in `data/manifests/upstream-sources.json`.

#### MrLar/AzurLaneData — **MIT, with a required attribution**

- Upstream: <https://github.com/MrLar/AzurLaneData>
- Pinned commit: `2279d10bef48a95de88f7b918d59b8df0bd3275f`
- Use: primary normalized dataset — ships, equipment, skills, augments;
  structural source for retrofit / research / collaboration / μ-series / META
  classification.
- License: **confirmed MIT.** `LICENSE.md` is present in the repository:
  MIT License, Copyright (c) 2024 Lars (MrLar) K.
- **Required attribution:** the project's README states that, on top of
  following the MIT license, you **must** credit Manjuu, Yongshi and Yostar
  Inc. It further states that all data in the JSON files is a *derivative* of
  Azur Lane game assets, and that those three entities retain the right to
  request the project's removal at any time. That credit is given in
  [section 3](#3-azur-lane-intellectual-property).
- Distributed with our application: **no** (fetched locally into `external/`).

#### Lycoris-AzurAPI (source repository) — **GPL-3.0**

- Upstream: <https://github.com/iujab/Lycoris-AzurAPI>
- Pinned commit: `460e24042172563425a228d0792ee641962bacee`
- Use: read-only reference for the installed npm package's own docs, schemas,
  and bundled data.
- License: **confirmed GPL-3.0** — `LICENSE` present, verbatim GNU GPL v3
  text; `package.json` declares `"license": "GPL-3.0"`. Same only-vs-or-later
  ambiguity described in section 2.1.
- Distributed with our application: **no** (fetched locally into `external/`).

#### AzurLaneTools/AzurLaneData — **license not found**

- Upstream: <https://github.com/AzurLaneTools/AzurLaneData>
- Pinned commit: `4cca5c2437007b62d30a6235fcfc0c0203231378`
- Use: raw EN-server game configuration; equipment/ship ID validation and
  cross-source reconciliation.
- License: **not found.** No `LICENSE`, `COPYING`, or `NOTICE` file exists
  anywhere in the repository's root tree at the pinned commit (verified against
  the full git tree, not just our sparse working checkout), and the README
  makes no license statement.
- **No license grant has been identified for this repository. We therefore make
  no claim that its contents may be redistributed.** Our project only reads it
  locally to generate derived data; we neither commit nor ship any of its
  files. Its content is extracted raw game data, so it is in any case subject
  to section 3.
- Distributed with our application: **no** (fetched locally into `external/`).

#### Fernando2603/AzurLane — **license not found**

- Upstream: <https://github.com/Fernando2603/AzurLane>
- Pinned commit (branch `5.0.0`): `27cf9a5f549b1ed48bc321bea6681d91802e945b`
- Use: optional supplementary parsed JSON (ship, equipment, skill, skin,
  nationality, hull-type metadata). Marked non-required in
  `src/data-sources/config.ts`.
- License: **not found.** No `LICENSE`, `COPYING`, or `NOTICE` file exists in
  the repository's root tree at the pinned commit (verified against the full
  git tree), and the README makes no license statement.
- **No license grant has been identified for this repository. We therefore make
  no claim that its contents may be redistributed.** Note that this repository
  also hosts extracted game artwork and audio; our sparse checkout deliberately
  excludes `images/` and `audio/`, and this project downloads no game asset
  binaries.
- Distributed with our application: **no** (fetched locally into `external/`).

### 2.4 Third-party data that *is* committed to this repository

One small set of third-party-derived files is tracked in git:

- `data/samples/upstream/lycoris/*.json` — a handful of unmodified sample
  records (`belfast`, `hood`, `neptune`, `akagi_mu`, `kizuna_ai`) copied
  verbatim from the installed `@lycoristech/azurapi` package, kept as fixtures
  documenting that package's real output shape.
- Origin and license: `@lycoristech/azurapi` 0.1.0, GPL-3.0 (section 2.1).
  Redistributing them inside this GPL-3.0-only repository is consistent with
  that license.
- They remain a derivative of Azur Lane game data and are therefore also
  subject to section 3.

Nothing from MrLar, AzurLaneTools, or Fernando2603 is committed.

---

## 3. Azur Lane intellectual property

**Azur Lane and all related copyrights and assets are the property of Manjuu,
Xiamen Yongshi, and Yostar Inc. respectively.**

This credit is given both because it is factually correct and because
MrLar/AzurLaneData — an upstream source this project depends on — explicitly
requires it.

Azur Lane Advisor is an unofficial, non-commercial fan project. It is not
developed, endorsed, sponsored by, or affiliated with Manjuu, Xiamen Yongshi,
Yostar, or any of their subsidiaries.

Ship names, character names, artwork, portraits, skins, skill icons, equipment
icons, audio, and other game assets and game data **remain the property of
their respective rights holders**. They are **not** licensed under GPL-3.0 by
this project, and **nothing in this repository's license grants any right to
them**. The GPL-3.0-only grant in [`LICENSE`](LICENSE) covers *our source
code* and nothing else.

Game data and assets are not covered by our license, are not redistributed by
us, and any use you make of them is your own responsibility. See
[`docs/open-source-distribution.md`](docs/open-source-distribution.md) for the
distribution boundaries this project maintains.

---

## Maintenance

When a dependency or upstream source is added, changed, or removed, its license
must be inspected from its actual local metadata and license files, and this
file must be updated in the same change. Do not record a license that is not
confirmed by a license file or package metadata; record "license not found" or
"ambiguous" instead.
