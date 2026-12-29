---
paths:
  - "package.json"
  - "pnpm-workspace.yaml"
  - ".github/workflows/*.yml"
  - "vite.config.ts"
  - "vite.docs.config.ts"
  - "tsconfig*.json"
---

# Release and versioning

## Versioning rules (observed from git history)

- Every user-visible change bumps `version` in `package.json` in the same commit as the code.
- Commit message format: `X.Y.Z - Imperative summary`, for example
  `8.15.0 - Skip reset dependent fields on setting form defaults`. Occasionally two commits share a version
  when the second is a follow-up before publishing.
- Minor bump for new options, behavior changes, dependency upgrades that change peer ranges.
  Patch bump for fixes and typing-only changes (`8.4.1`, `8.4.2`, `8.12.1`).
  Major bump for renames of public field/API properties (`8.0.0` renamed `cleanValue` to `normalizedValue`
  and `value` to `displayValue`).
- No git tags and no CHANGELOG file. The commit log is the changelog.
- README.md must be updated in the same commit when public API changes; it is copied into the npm package.

## Publish flow

`.github/workflows/publish.yml` runs on every push to the `release` branch:

1. `actions/checkout`, Node `24.21.0`, pnpm from `packageManager` in `package.json` (12.4.1).
2. `pnpm install`.
3. `pnpm publish --access public --no-git-checks`, signed in to npm by trusted publishing: the job's
   `id-token: write` lets pnpm request a GitHub OIDC token. npm runs the `prepublishOnly` script first:
   `CI=1 pnpm clean && pnpm typecheck && pnpm test && pnpm build`. A type error or a failing test blocks the publish.

So a release is:

```bash
# on main, after the version-bump commit is pushed
git push origin main:release
```

Nothing else tags or announces the version. If `release` has diverged, merge `main` into it instead of
force-pushing.

## Local pre-release check

```bash
CI=1 pnpm run prepublishOnly
pnpm publish --dry-run --no-git-checks     # inspect the file list
pnpm lint                                  # expect the known 42 baseline errors, nothing new
```

## Build outputs (`pnpm build`, `vite.config.ts`)

Two runs of Vite share `src/index.ts` as the entry, in this order: `vite build` empties `dist` and writes the
production bundles, `vite build --mode development` adds the development one. Vite checks no types: `tsc` does, with
`tsconfig.build.json` (declarations only, excludes `src/docs`, `__mocks__`, `__tests__`):

| Output | Mode | Export condition |
| --- | --- | --- |
| `dist/index.mjs` | production, ESM (keeps its whitespace, as Vite does for an ESM library) | `import`, `default` |
| `dist/index.cjs` | production, CommonJS | `require` |
| `dist/index.dev.cjs` | development, CommonJS | `development` |
| `dist/**/*.d.ts` | from `tsc` | `types` -> `dist/index.d.ts` |

The script then copies `README.md` and `LICENSE` into `dist/`. `package.json` `files` publishes `dist`
only, excluding `__mocks__` and `__tests__`. Only `react` and `react/jsx-runtime` are `external`; anything else
imported from `src` (including `@react-hive/honey-utils`) is bundled.

`pnpm build-docs` (`vite.docs.config.ts`) builds the MDX
playground from `src/docs/index.tsx` into `dist-docs/`. It is experimental and not published.

## Dependencies

- Runtime: `@react-hive/honey-utils` (pinned exact, 5.2.0 since 8.22.0). Same author and org; upgrade in
  lockstep when it adds helpers this package needs. 5.0.0 changed some helpers' results (`isObject(null)` is
  `false`); the one `isObject` call here already checks for `null` first.
- Peers: `react` and `react-dom` `^19`, plus `@mdx-js/react` (only used by `src/docs`).
- Dev dependencies are pinned exact except `@types/react*`. TypeScript is 7, the native
  compiler, and `@types/node` stays on Node 24's line, the Node this package runs on.
- pnpm (since 11) verifies the lockfile against supply-chain policies on install. Since 12 the lockfile also pins
  pnpm itself (`packageManagerDependencies`), so a `packageManager` bump changes `pnpm-lock.yaml` too. `pnpm-workspace.yaml` carries a
  `minimumReleaseAgeExclude` entry for `@react-hive/honey-utils@5.2.0` (pnpm added it on upgrading to it the day
  after it was published). If `pnpm install` refuses a just-published version, add an exclusion there deliberately
  rather than disabling the check.
