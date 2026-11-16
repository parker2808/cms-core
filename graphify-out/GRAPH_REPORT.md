# Graph Report - b3-admin  (2026-11-16)

## Corpus Check
- cluster-only mode — file stats not available

## Summary
- 576 nodes · 984 edges · 22 communities (21 shown, 1 thin omitted)
- Extraction: 100% EXTRACTED · 0% INFERRED · 0% AMBIGUOUS · INFERRED: 3 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `725f9622`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- tree-renderer.test.mjs
- contracts.ts
- validation.ts
- package.json
- schema.ts
- with
- editing.ts
- exports
- steps
- render.ts
- react.ts
- PageKey
- compilerOptions
- admin/package.json
- api/package.json
- pnpm-workspace.yaml
- compilerOptions
- engine.test.mjs
- policy.ts
- snapshot.ts
- mock-api.mjs
- api/package.json

## God Nodes (most connected - your core abstractions)
1. `readTree()` - 23 edges
2. `compilerOptions` - 17 edges
3. `zod` - 15 edges
4. `DraftAutosave` - 14 edges
5. `compilerOptions` - 14 edges
6. `next` - 14 edges
7. `cms()` - 12 edges
8. `Builder()` - 12 edges
9. `PageKey` - 11 edges
10. `react` - 11 edges

## Surprising Connections (you probably didn't know these)
- `react@^19.0.0` --declares--> `react`  [EXTRACTED]
  apps/admin/package.json → package.json
- `zod@^4.0.0` --declares--> `zod`  [EXTRACTED]
  apps/admin/package.json → package.json
- `applyTreeOperation()` --calls--> `applyTreeOperation()`  [EXTRACTED]
  test/tree-editing.test.mjs → src/tree/editing.ts
- `react-dom@^19.0.0` --declares--> `react-dom`  [EXTRACTED]
  apps/admin/package.json → package.json
- `typescript@^5.9.3` --declares--> `typescript`  [EXTRACTED]
  apps/admin/package.json → package.json

## Import Cycles
- None detected.

## Communities (22 total, 1 thin omitted)

### Community 0 - "tree-renderer.test.mjs"
Cohesion: 0.05
Nodes (37): tree, checkDependencies(), checkSpecifier(), root, scanSource(), visit(), caps, dist (+29 more)

### Community 1 - "contracts.ts"
Cohesion: 0.06
Nodes (49): pageSnapshotBlockSchema, pageSnapshotSeoSchema, convertLegacySnapshot(), LegacyConversion, migrateTree(), sameShape(), upgradeNode(), ColumnNode (+41 more)

### Community 2 - "validation.ts"
Cohesion: 0.07
Nodes (35): AutosaveState, AutosaveStatus, BuilderDraftSnapshot, canonical(), DraftAutosave, DraftScheduler, DraftSnapshot, DraftTransport (+27 more)

### Community 3 - "package.json"
Cohesion: 0.08
Nodes (22): config, metadata, LoginPage(), BuilderPage(), PagesPage(), Builder(), publish(), save() (+14 more)

### Community 4 - "schema.ts"
Cohesion: 0.06
Nodes (41): react-dom@^19.0.0, devDependencies, eslint@^10.13.0, eslint-config-prettier@^10.1.8, @eslint/js@^10.0.1, eslint-plugin-simple-import-sort@^14.0.0, react@^19.0.0, react-dom@^19.0.0 (+33 more)

### Community 5 - "with"
Cohesion: 0.08
Nodes (29): dependencies, next@^16.0.0, @parker2808/cms-core@workspace:*, react@^19.0.0, zod@^4.0.0, devDependencies, @axe-core/playwright@^4.11.0, @playwright/test@^1.58.0 (+21 more)

### Community 6 - "editing.ts"
Cohesion: 0.07
Nodes (29): SOURCE_SHA, source_sha, jobs, tarball, name, on, workflow_dispatch, permissions (+21 more)

### Community 7 - "exports"
Cohesion: 0.08
Nodes (23): runs-on, steps, strategy, timeout-minutes, jobs, admin, shard, name (+15 more)

### Community 8 - "steps"
Cohesion: 0.09
Nodes (22): import, require, types, import, require, types, exports, ./contracts (+14 more)

### Community 9 - "render.ts"
Cohesion: 0.10
Nodes (20): jobs, standalone, name, on, pull_request, push, permissions, contents (+12 more)

### Community 10 - "react.ts"
Cohesion: 0.10
Nodes (20): AdminBlock, adminBlockSchema, blockKeySchema, BlockRef, BlockRole, BlockSurface, blockSurfaceSchema, invalidPreviewBlockSchema (+12 more)

### Community 11 - "PageKey"
Cohesion: 0.10
Nodes (19): compilerOptions, allowJs, baseUrl, esModuleInterop, incremental, isolatedModules, jsx, lib (+11 more)

### Community 12 - "compilerOptions"
Cohesion: 0.18
Nodes (18): InvalidPreviewBlock, PublicBlock, renderBlocks(), ServerRendererProps, Breakpoint, headingContent(), InvalidMediaError, Properties (+10 more)

### Community 13 - "admin/package.json"
Cohesion: 0.19
Nodes (16): createEditorMetadata(), EditorMetadata, DEFAULT_WIDGET_KIND, isLocalized(), JsonSchema, kindFor(), SchemaField, SchemaFieldKind (+8 more)

### Community 14 - "api/package.json"
Cohesion: 0.24
Nodes (13): Context, dynamic, headers, proxy(), dynamic, GET(), adminOrigin(), allowedRequest() (+5 more)

### Community 15 - "pnpm-workspace.yaml"
Cohesion: 0.18
Nodes (7): PageKey, PageSnapshot, AuditWriter, AuthorizationPolicy, CacheInvalidator, MediaResolver, PageRepository

### Community 16 - "compilerOptions"
Cohesion: 0.12
Nodes (15): compilerOptions, esModuleInterop, forceConsistentCasingInFileNames, isolatedModules, lib, module, moduleResolution, noEmit (+7 more)

### Community 17 - "engine.test.mjs"
Cohesion: 0.18
Nodes (10): createRegistry(), defineBlock(), insertSortOrder(), nextBlockKey(), orderBlocks(), OrderedBlock, block, definition (+2 more)

### Community 18 - "policy.ts"
Cohesion: 0.22
Nodes (9): BlockDefinition, isBlockAllowedOnPage(), BlockRegistry, checkBlockLayout(), checkBlockLimit(), checkBlockRole(), checkH1Insert(), checkPageAllowance() (+1 more)

### Community 19 - "snapshot.ts"
Cohesion: 0.36
Nodes (9): PageSnapshotBlock, pageSnapshotSchema, findBlock(), buildSnapshot(), copyValue(), hasUnknownFields(), migrateSnapshot(), readSnapshot() (+1 more)

### Community 20 - "mock-api.mjs"
Cohesion: 0.50
Nodes (3): name, private, version

## Knowledge Gaps
- **1 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `zod` connect `schema.ts` to `tree-renderer.test.mjs`, `contracts.ts`, `package.json`, `with`, `react.ts`, `admin/package.json`, `engine.test.mjs`?**
  _High betweenness centrality (0.233) - this node is a cross-community bridge._
- **Should `tree-renderer.test.mjs` be split into smaller, more focused modules?**
  _Cohesion score 0.05144230769230769 - nodes in this community are weakly interconnected._
- **Why does `react` connect `package.json` to `tree-renderer.test.mjs`, `schema.ts`, `with`?**
  _High betweenness centrality (0.060) - this node is a cross-community bridge._
- **Should `contracts.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.0576271186440678 - nodes in this community are weakly interconnected._
- **Why does `exports` connect `steps` to `schema.ts`?**
  _High betweenness centrality (0.057) - this node is a cross-community bridge._
- **Should `validation.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.07474600870827286 - nodes in this community are weakly interconnected._
- **Should `package.json` be split into smaller, more focused modules?**
  _Cohesion score 0.07764705882352942 - nodes in this community are weakly interconnected._