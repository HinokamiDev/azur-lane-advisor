# Asset capability audit

Investigation only. Nothing in this document implements asset downloading,
caching, offline packs, or a provider/resolver. It records what the project
**already knows** about images, from the normalized master data and the pinned
upstream clones.

Machine-readable companion: [`data/manifests/asset-capability.json`](../data/manifests/asset-capability.json).

Pinned inputs for this audit:

| Source | Pin |
|---|---|
| MrLar/AzurLaneData | `2279d10bef48a95de88f7b918d59b8df0bd3275f` |
| AzurLaneTools/AzurLaneData | `4cca5c2437007b62d30a6235fcfc0c0203231378` |
| Fernando2603/AzurLane | `27cf9a5f549b1ed48bc321bea6681d91802e945b` |
| Lycoris-AzurAPI (source) | `460e24042172563425a228d0792ee641962bacee` |
| `@lycoristech/azurapi` | 0.1.0 |
| Master data schema | v1 (877 ships, 928 equipment, 3103 skills, 248 augments) |

## The headline finding

**Master data contains no image URLs and no repository-relative image paths —
not one.** Every asset reference currently in `data/generated/master/` is an
*asset identifier* inherited from MrLar. All complete remote URLs live in the
upstream sources (Lycoris and Fernando), which the normalizer does not carry
into master data.

This is a design property, not a defect: master data stays free of any network
dependency, and the identifiers it does carry are exactly the join keys the URL
providers are addressed by. No normalization change is required, and none is
made here.

## Per-family results

Coverage is measured against master-data record counts.

| Family | Normalized field | Format | Coverage | Provider for actual images |
|---|---|---|---|---|
| Ship icon identifier | `ship.iconRef` | asset identifier | **877/877 (100%)** | — (it *is* the join key) |
| Ship thumbnail | *(none)* | complete remote URL | **752/877 (85.7%)** | Lycoris |
| Ship portrait / painting | *(none)* | complete remote URL | **752/877 (85.7%)** | Lycoris (WebP), Fernando (PNG) |
| Ship skins | `ship.skinIds` | asset identifier | **701/877 (79.9%)** ships, 1543 skin ids | Fernando (2036 skins), Lycoris (2189 URLs) |
| Skill icon | `skill.iconRef` | asset identifier | **2764/3103 (89.1%)** | Fernando — but only **68.8%** |
| Equipment icon | `equipment.iconRef` | asset identifier | **928/928 (100%)** | Fernando — **91.4%** |
| Augment icon | `augment.iconRef` | asset identifier | **248/248 (100%)** | **none — 0%** |
| Faction icon | `ship.faction.id` | complete remote URL | **22/29 codes (75.9%)**, 853/877 ships (97.3%) | Fernando |
| Hull-type icon | `ship.hullType.id` | complete remote URL | **17/17 codes (100%)**, 877/877 ships | Fernando |
| Rarity icon | `ship.rarity.id` | **missing** | **0%** | **none** |
| Stat/attribute icon | *(none)* | complete remote URL | 16/16 | Fernando |

### Ship icon identifier — `ship.iconRef`

MrLar `data/ships.json` → `icon`. A bare asset base name, e.g. Belfast →
`"beierfasite"`. 100% populated, 877 unique, zero duplicates, zero malformed.

It is not an image. Its value is that **Lycoris painting URLs are literally
`paintings/{iconRef}.webp`** — so `iconRef` is the cross-provider join key for
default ship art, and it is already in master data.

### Ship thumbnails and paintings — Lycoris

Not in master data. `@lycoristech/azurapi` `data/ships.json` carries:

- `thumbnail` — 752/752 Lycoris ships (100%), keyed by **canonical ship id**
  (`thumbnails/20212.png`), which makes the join trivial.
- `skins[].image` / `skins[].images.default` / `skins[].images.censored` —
  2189 unique painting URLs, WebP. In every record inspected, `images.censored`
  was identical to `images.default`.
- `wikiUrl` — 752 links to `azurlane.koumakan.jp`. These are **HTML pages, not
  images** (confirmed by probe).

Lycoris matches 752 of our 877 master ships (85.7%) via `sourceIds.lycoris`.

### Ship skins — `ship.skinIds`

MrLar `data/ships.json` → `skins`. Integer skin ids only; no images. 701 of 877
ships (79.9%) have at least one. All 1543 referenced ids resolve in MrLar's
`data/skins.json`; 1286 (83.3%) also resolve in Fernando's `skin.json`.

> **Trap for any future resolver: `skinIds` never contains the default skin.**
> Zero of the 750 default skin ids (`gid * 10`) appear in any ship's `skinIds`,
> though all 750 exist in Fernando. Belfast's `skinIds` are `202121…202128`
> (8 entries) while Fernando lists `202120…202128` (9). Default ship art must be
> resolved through `iconRef`, Lycoris, or Fernando — **never** by assuming
> `skinIds[0]` is the default.

Fernando's per-skin asset variants, across 2036 skins:

| Field | With URL | % |
|---|---|---|
| `painting` | 2036 | 100% |
| `banner` | 2036 | 100% |
| `chibi` | 2036 | 100% |
| `icon` | 2036 | 100% |
| `qicon` | 2036 | 100% |
| `shipyard` | 2036 | 100% |
| `background` | 1053 | 51.7% |
| `painting_n` | 904 | 44.4% |

### Skill icons — `skill.iconRef`

The messiest family. MrLar `data/skills.json` → `icon` is a **mixed-type
field**:

- 2485 plain numbers,
- 279 **namespaced strings** of the form `"augments/10820"` — the skill's icon
  lives in the *augment* asset space,
- 339 `null`.

That gives 2764/3103 (89.1%) with any identifier. Reuse is heavy and
legitimate: icon `20000` is shared by 108 skills (747 duplicate references
overall).

Fernando's `skill_icon.json` supplies URLs but is keyed by **canonical skill
id, not by `iconRef`**, and covers only **2134/3103 (68.8%)** — the weakest
coverage of any populated family.

### Equipment icons — `equipment.iconRef`

100% populated (928/928) but only **574 distinct** values; 354 references are
duplicates. This is correct, not corrupt — tiers of the same gun share one icon
(e.g. `14000` is used by 4 records).

Fernando's `equipment_icon.json` (849 entries, keyed by equipment id, **not**
by `iconRef`) covers **848/928 (91.4%)**.

### Augment icons — the biggest gap

All 248 augments carry an `iconRef` (100%), and **not one of them can be turned
into an image.** Fernando has no augment icon file; Lycoris exposes no augment
images. Every augment icon reference is currently unresolvable. This is the
most serious gap found.

### Faction, hull-type, rarity

- **Faction** — Fernando `nationality_icon.json`, 25 entries. Covers 22 of the
  29 distinct faction ids in master (75.9%), but only 24 ships are affected, so
  ship-level coverage is 853/877 (97.3%). Uncovered: `11 kingdom_of_tulipa`,
  `12 liga_de_pedreria`, `111 to_love_ru`, `112 black_rock_shooter`,
  `113 yumia`, `114 danmachi`, `115 date_a_live` — newer factions and collabs.
- **Hull type** — Fernando `hulltype.json`, 19 entries with `icon` / `tech` /
  `title` / `label` variants. Covers all 17 hull ids used by master (100%).
- **Rarity** — **no rarity icon exists in any source.** Only codes are
  available (`common_t2`, `rare`, `elite`, `super_rare`, `ultra_rare`).

Master data stores no reference for these three; the join is
`faction.id` / `hullType.id` → the Fernando map key.

## Cross-provider observations

- **MrLar and Fernando share one skin ID space.** 1286 skin ids appear in both;
  for all 1286 the skin name is identical — **100% agreement, zero
  disagreements**. The id spaces are the same, not merely similar.
- **Lycoris and Fernando are redundant for ship art, complementary for skins.**
  Lycoris serves paintings as WebP; Fernando serves the same paintings as PNG
  *plus* banner/chibi/icon/qicon/shipyard.
- **Icon URL maps are keyed by entity id, not by `iconRef`.** Fernando's
  equipment and skill icon maps take the canonical entity id. The MrLar
  `iconRef` in master lives in a different, deduplicated asset-id space and is
  **not** the key into them. Confusing the two would silently mis-resolve icons.
- **AzurLaneTools contributes no usable image references.** Its EN files in
  scope hold no image URLs for these families. It does expose a `skin_id` field
  on `ship_data_statistics.json`, which could supply the default skin id MrLar
  omits — noted, not pursued.

## Reference quality

Across every upstream source: **20,122 remote image URLs, 0 malformed, 0
non-HTTPS.** All 20,122 resolve to a **single host, `raw.githubusercontent.com`**
(17,933 PNG + 2,189 WebP). There is no CDN-backed provider and no fallback host.

## Representative reachability

HTTP HEAD only, redirects followed. **No image body was downloaded, stored, or
committed.** 13 probes, at most 3 per family — all returned **HTTP 200** with
the expected content type.

| Family | Provider | Status | Content type | ~Bytes | Redirects | Final host |
|---|---|---|---|---|---|---|
| ship-thumbnail | Lycoris | 200 | `image/png` | 101,630 | 0 | GitHub raw |
| ship-painting | Lycoris | 200 | `image/webp` | 131,818 | 0 | GitHub raw |
| ship-painting | Lycoris | 200 | `image/webp` | 127,834 | 0 | GitHub raw |
| ship-skin (painting) | Fernando | 200 | `image/png` | **839,509** | 0 | GitHub raw |
| ship-skin (chibi) | Fernando | 200 | `image/png` | 25,569 | 0 | GitHub raw |
| ship-skin (icon) | Fernando | 200 | `image/png` | 27,298 | 0 | GitHub raw |
| equipment-icon | Fernando | 200 | `image/png` | 26,364 | 0 | GitHub raw |
| equipment-icon | Fernando | 200 | `image/png` | 25,428 | 0 | GitHub raw |
| skill-icon | Fernando | 200 | `image/png` | 24,964 | 0 | GitHub raw |
| skill-icon | Fernando | 200 | `image/png` | 23,807 | 0 | GitHub raw |
| faction-icon | Fernando | 200 | `image/png` | 78,318 | 0 | GitHub raw |
| hulltype-icon | Fernando | 200 | `image/png` | 2,013 | 0 | GitHub raw |
| wiki page | Lycoris `wikiUrl` | 200 | `text/html` | 568 | 1 | wiki (`koumakan.jp`) |

Two things worth carrying forward: Fernando's full-size paintings are large
(~840 KB each), and the wiki link is HTML — **the wiki is not an image
provider**.

## Provider candidates

No architectural choice is made here.

### Fernando raw GitHub URLs
Covers the most families: ship skins, paintings, equipment, skill, faction,
hull-type and stat icons.
**Strengths** — broadest family coverage; rich per-skin variants; URLs already
keyed by ids in master data; all probes 200.
**Weaknesses** — **no license**; largest files; `raw.githubusercontent.com`
rate limits; no augment or rarity icons; the source is marked *non-required*, so
it may be absent.
**Status** — candidate primary/fallback for icon families, **pending license
review**.

### Lycoris images (`iujab/azurlane-images`)
Ship art only.
**Strengths** — thumbnails keyed directly by canonical ship id; WebP is much
smaller than Fernando's PNG; arrives via an already-installed dependency; all
probes 200.
**Weaknesses** — ship art only; misses 125 master ships; rate limits; **the
images live in a separate repository that is not in
`data/manifests/upstream-sources.json` and had never been audited**.
**Status** — candidate primary for ship art, **pending license review**.

### MrLar identifiers
**Not an image provider.** It hosts no images. It is the identifier layer
(`iconRef`, `skinIds`) that the URL providers are addressed by, already
normalized with provenance, MIT-licensed, and network-free.

### Azur Lane Wiki (`azurlane.koumakan.jp`)
**Unsuitable as an image provider** — Lycoris' 752 `wikiUrl` values are HTML
pages, confirmed by probe. Scraping it would be a new, unaudited upstream
dependency.

### Repository-relative assets
**Unsuitable — forbidden.** Committing game artwork to this repository is
prohibited by [`open-source-distribution.md`](./open-source-distribution.md).

### Local offline pack / user-side cache
Would inherit its provider's coverage and remove runtime dependence on
`raw.githubusercontent.com`. It cannot fix the augment- and rarity-icon gaps,
because no upstream has those images. Must remain **separate from the source
repository and from the GPL-3.0-only license**. A candidate for a later,
explicitly authorized phase.

## Licensing — read before building anything on this

This audit records URLs and identifiers. **Recording a URL is not a claim of
ownership over, or a right to redistribute, the file it points to.**

- **Azur Lane artwork, icons, portraits and skins are the property of Manjuu,
  Xiamen Yongshi and Yostar Inc.** They are **not GPL project assets** and are
  not relicensed by this project.
- **No remote image may be copied into this source repository.** This audit
  downloaded no image bodies and committed none.
- **Fernando2603/AzurLane has no identifiable license** (already recorded in
  [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md)). It must not be
  described as granting redistribution rights.
- **New finding — `iujab/azurlane-images` has no license either.** The
  repository that actually hosts the images Lycoris links to returned HTTP 404
  for `LICENSE`, `LICENSE.md`, `LICENSE.txt` and `COPYING` on its default
  branch (`README.md` returned 200). **The GPL-3.0 license of the
  `@lycoristech/azurapi` package does not extend to it.** The package is
  licensed; the artwork it points at is not.
- **MrLar/AzurLaneData** is MIT but distributes no images, so no image
  redistribution question arises. Its required credit to Manjuu, Yongshi and
  Yostar Inc. is given in `THIRD_PARTY_NOTICES.md`.
- A future application **may** resolve and cache assets locally for a user. That
  is an act by the user, distinct from redistribution by this project.
- A future offline pack must remain **separate from the source repository and
  the application license**.

**Every image provider available to this project currently carries unresolved
licensing status.** Shipping any prebuilt asset pack would require a separate
review first.

## Summary of gaps

| Gap | Severity |
|---|---|
| Augment icons have **no image provider at all** (0/248 resolvable) | high |
| Rarity icons exist in **no source** | medium |
| Skill icon URL coverage is only 68.8%; 339 skills have a `null` `iconRef` and 279 use a namespaced `augments/NNNN` id | medium |
| 125 master ships have no Lycoris record; 127 have no Fernando skin record — ship art caps at ~86% | medium |
| **All** 20,122 remote image URLs depend on one host with rate limits and no fallback | medium |
| 80 equipment records have no Fernando icon URL | low |
| 7 faction ids (newer factions/collabs, 24 ships) have no icon | low |
| Master data carries no image URLs — any resolver must join identifiers at runtime | informational (by design) |
