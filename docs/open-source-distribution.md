# Open-Source Distribution

What this project publishes, what it deliberately does not publish, and where
the boundaries sit. This is a factual description of the project's own rules —
it is not legal advice.

Licensing status of each dependency and upstream source is recorded in
[`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md).

## Application source code

The application source code is licensed **GPL-3.0-only** ([`LICENSE`](../LICENSE)).

That covers what we wrote: `src/`, `scripts/`, `tests/`, `docs/`, `schemas/`,
and the project configuration. It does not cover game data or game assets.

GPL-3.0-only is the compatible choice rather than an arbitrary one:
`@lycoristech/azurapi`, a GPL runtime dependency, is imported directly by our
normalization code.

## What is not in the repository

- **External repository clones are not committed.** `external/` is gitignored.
  Every user runs `npm run data:bootstrap` themselves, which clones the pinned
  upstream commits onto their own machine.
- **Generated master data is not committed.** `data/generated/` is gitignored.
  The source of truth is our code plus the pinned upstream commits recorded in
  `data/manifests/upstream-sources.json`.
- **No game asset binaries are fetched or stored.** The project downloads no
  ship portraits, skin artwork, chibis, skill icons, equipment icons, or audio.
  The sparse checkouts explicitly exclude the upstream `images/` and `audio/`
  trees.

## License notices must be preserved

npm dependency license files and any upstream `LICENSE` / `NOTICE` files stay
intact where they are. We do not strip, rewrite, or summarize them away.
`THIRD_PARTY_NOTICES.md` records each source's confirmed license — or records
explicitly that a license could not be confirmed. Two upstream data
repositories currently have **no identifiable license**; we make no claim that
their contents may be redistributed, and we do not redistribute them.

## Game assets are not project assets

If ship portraits, skin artwork, skill icons, equipment icons, or any other
Azur Lane assets are ever downloaded by a user or a future feature, they are
**not** GPL project assets and must never be treated as such:

- They are the property of Manjuu, Xiamen Yongshi, and Yostar Inc.
- They are not relicensed by this project, and our GPL-3.0-only grant confers
  no rights over them.
- They must not be committed to this repository.
- Any asset cache or offline asset pack must stay **outside** the source
  repository — a separate, gitignored, locally-generated artifact, never a
  tracked directory and never part of a source release.

The same holds for game *data*: the normalized master data in
`data/generated/` is derived from Azur Lane game data and is not ours to
relicense.

## Personal account data

Personal account data — owned ships, levels, equipment loadouts, screenshots,
exports, or any other account state — **must never be committed**. It is out of
scope for the current phase entirely, and when it does arrive it stays local to
the user's machine, separate from master data, and outside version control.

## Generated master data in public releases

`data/generated/master/` is gitignored today. If a future release ever proposes
shipping generated master data as a build artifact, that requires a separate
review first: the data is derived from upstream sources whose licenses are
partly unconfirmed, and from Azur Lane game data whose rights are not ours.
Regenerating it locally from pinned commits — the current design — avoids that
question. Distributing it does not.

## What you may do with this project

- You may **fork, modify, and redistribute** the GPL-covered application code,
  under the terms of GPL-3.0-only. Those terms include passing the same
  freedoms on: source availability, and the same license on derivative works.
- You may run it entirely locally. **No paid service, hosting provider, account
  system, telemetry, or cloud dependency is required.** The license imposes no
  such requirement, and neither does the code. The only network access the
  project needs is the initial `npm install` and `npm run data:bootstrap`,
  which fetch from npm and GitHub.
- Your rights over the Azur Lane names, data, and assets that this tool reads
  are a separate matter from the GPL grant, and are unaffected by it.
