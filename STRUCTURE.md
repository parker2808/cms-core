# Repository structure

- `src/`, `test/`, `scripts/`: standalone `@parker2808/cms-core` library, dependency-boundary checks, packed-export tests, and gzip budget measurement.
- `docs/`: package specs, agent guidance, lessons, Studio v2 proposals under `docs/plans/studio-v2/` (not approved), and archived Goal B proposals under `docs/archive/`.
- `.github/workflows/`: `release-gate.yml` (frozen install, typecheck, lint, deps, test, build, optional Gitleaks) and `release-asset.yml` (private GitHub Release tarball). No application or deploy workflows.

The repository root is the publishable library package. Its `package.json` name, subpath exports, `typesVersions`, `files`, and `sideEffects` define the release artifact. Host applications, APIs, databases, and content management live in [lil.p](https://github.com/parker2808/lil.p), not in this tree.