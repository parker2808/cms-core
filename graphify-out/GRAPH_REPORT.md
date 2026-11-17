# Graph Report - b3-admin  (2026-11-16)

## Corpus Check
- cluster-only mode — file stats not available

## Summary
- 584 nodes · 995 edges · 35 communities (33 shown, 2 thin omitted)
- Extraction: 100% EXTRACTED · 0% INFERRED · 0% AMBIGUOUS · INFERRED: 3 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `ecd4cbf2`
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
- react-exports.test.mjs
- policy.ts
- snapshot.ts
- measure-cms-core.mjs
- scripts
- scripts
- ref_node_url
- api/package.json
- pnpm-workspace.yaml
- scripts
- scripts
- api/package.json
- pnpm-workspace.yaml

## God Nodes (most connected - your core abstractions)
1. `readTree()` - 23 edges
2. `compilerOptions` - 17 edges
3. `next` - 15 edges
4. `zod` - 15 edges
5. `DraftAutosave` - 14 edges
6. `compilerOptions` - 14 edges
7. `cms()` - 13 edges
8. `Builder()` - 12 edges
9. `PageKey` - 11 edges
10. `react` - 11 edges

## Surprising Connections (you probably didn't know these)
- `react@^19.0.0` --declares--> `react`  [EXTRACTED]
  apps/admin/package.json → package.json
- `applyTreeOperation()` --calls--> `applyTreeOperation()`  [EXTRACTED]
  test/tree-editing.test.mjs → src/tree/editing.ts
- `react-dom@^19.0.0` --declares--> `react-dom`  [EXTRACTED]
  apps/admin/package.json → package.json
- `zod@^4.0.0` --declares--> `zod`  [EXTRACTED]
  apps/admin/package.json → package.json
- `typescript@^5.9.3` --declares--> `typescript`  [EXTRACTED]
  apps/admin/package.json → package.json

## Import Cycles
- None detected.

## Communities (35 total, 2 thin omitted)

### Community 0 - "tree-renderer.test.mjs"
Cohesion: 0.07
Nodes (26): config, metadata, LoginPage(), BuilderPage(), PagesPage(), metadata, Builder(), publish() (+18 more)

### Community 1 - "contracts.ts"
Cohesion: 0.07
Nodes (33): AutosaveState, AutosaveStatus, BuilderDraftSnapshot, canonical(), DraftAutosave, DraftScheduler, DraftSnapshot, DraftTransport (+25 more)

### Community 2 - "validation.ts"
Cohesion: 0.07
Nodes (29): SOURCE_SHA, source_sha, jobs, tarball, name, on, workflow_dispatch, permissions (+21 more)

### Community 3 - "package.json"
Cohesion: 0.08
Nodes (23): runs-on, steps, strategy, timeout-minutes, jobs, admin, shard, name (+15 more)

### Community 4 - "schema.ts"
Cohesion: 0.09
Nodes (22): import, require, types, import, require, types, exports, ./contracts (+14 more)

### Community 5 - "with"
Cohesion: 0.10
Nodes (20): jobs, standalone, name, on, pull_request, push, permissions, contents (+12 more)

### Community 6 - "editing.ts"
Cohesion: 0.10
Nodes (20): AdminBlock, adminBlockSchema, blockKeySchema, BlockRef, BlockRole, BlockSurface, blockSurfaceSchema, invalidPreviewBlockSchema (+12 more)

### Community 7 - "exports"
Cohesion: 0.12
Nodes (18): ColumnNode, ComponentNode, ContentNode, GridNode, LegacyComponentNode, NodeBase, PageNode, responsiveSchema (+10 more)

### Community 8 - "steps"
Cohesion: 0.14
Nodes (17): devDependencies, @axe-core/playwright@^4.11.0, @playwright/test@^1.58.0, @types/node@^22.0.0, @types/react@^19.0.0, @types/react-dom@^19.0.0, typescript@^5.9.3, name (+9 more)

### Community 9 - "render.ts"
Cohesion: 0.10
Nodes (19): compilerOptions, allowJs, baseUrl, esModuleInterop, incremental, isolatedModules, jsx, lib (+11 more)

### Community 10 - "react.ts"
Cohesion: 0.18
Nodes (18): InvalidPreviewBlock, PublicBlock, renderBlocks(), ServerRendererProps, Breakpoint, headingContent(), InvalidMediaError, Properties (+10 more)

### Community 11 - "PageKey"
Cohesion: 0.17
Nodes (18): pageSnapshotBlockSchema, pageSnapshotSeoSchema, convertLegacySnapshot(), LegacyConversion, jsonRecordSchema, ResponsiveProps, SectionNode, TREE_LIMITS (+10 more)

### Community 12 - "compilerOptions"
Cohesion: 0.19
Nodes (16): createEditorMetadata(), EditorMetadata, DEFAULT_WIDGET_KIND, isLocalized(), JsonSchema, kindFor(), SchemaField, SchemaFieldKind (+8 more)

### Community 13 - "admin/package.json"
Cohesion: 0.24
Nodes (13): Context, dynamic, headers, proxy(), dynamic, GET(), adminOrigin(), allowedRequest() (+5 more)

### Community 14 - "api/package.json"
Cohesion: 0.11
Nodes (14): button, column, divider, grid, heading, image, labels, paragraph (+6 more)

### Community 15 - "pnpm-workspace.yaml"
Cohesion: 0.18
Nodes (7): PageKey, PageSnapshot, AuditWriter, AuthorizationPolicy, CacheInvalidator, MediaResolver, PageRepository

### Community 16 - "compilerOptions"
Cohesion: 0.12
Nodes (15): compilerOptions, esModuleInterop, forceConsistentCasingInFileNames, isolatedModules, lib, module, moduleResolution, noEmit (+7 more)

### Community 17 - "engine.test.mjs"
Cohesion: 0.14
Nodes (15): dependencies, next@^16.0.0, @parker2808/cms-core@workspace:*, react@^19.0.0, react-dom@^19.0.0, zod@^4.0.0, react-dom@^19.0.0, zod@^4.0.0 (+7 more)

### Community 18 - "policy.ts"
Cohesion: 0.18
Nodes (12): devDependencies, eslint-config-prettier@^10.1.8, @eslint/js@^10.0.1, eslint-plugin-simple-import-sort@^14.0.0, react@^19.0.0, tsup@^8.5.0, typescript-eslint@^8.72.0, eslint-config-prettier (+4 more)

### Community 19 - "snapshot.ts"
Cohesion: 0.14
Nodes (13): eslint@^10.13.0, engines, node, files, license, name, packageManager, private (+5 more)

### Community 20 - "mock-api.mjs"
Cohesion: 0.19
Nodes (10): createRegistry(), defineBlock(), insertSortOrder(), nextBlockKey(), orderBlocks(), OrderedBlock, block, definition (+2 more)

### Community 21 - "api/package.json"
Cohesion: 0.18
Nodes (9): contrast(), feedback, indicators, luminance(), manifest, source, specialPairs, surfaces (+1 more)

### Community 22 - "react-exports.test.mjs"
Cohesion: 0.24
Nodes (3): measure(), definition, require

### Community 23 - "policy.ts"
Cohesion: 0.31
Nodes (10): PageSnapshotBlock, pageSnapshotSchema, checkH1Insert(), findBlock(), buildSnapshot(), copyValue(), hasUnknownFields(), migrateSnapshot() (+2 more)

### Community 24 - "snapshot.ts"
Cohesion: 0.20
Nodes (3): hostBlocks, canonical(), source

### Community 25 - "measure-cms-core.mjs"
Cohesion: 0.33
Nodes (5): checkDependencies(), checkSpecifier(), root, scanSource(), visit()

### Community 27 - "scripts"
Cohesion: 0.25
Nodes (5): caps, dist, packageFile, root, source

### Community 28 - "ref_node_url"
Cohesion: 0.25
Nodes (8): BlockDefinition, isBlockAllowedOnPage(), BlockRegistry, checkBlockLayout(), checkBlockLimit(), checkBlockRole(), checkPageAllowance(), PolicyFinding

### Community 29 - "api/package.json"
Cohesion: 0.25
Nodes (7): TREE_VERSION, treeDocumentSchema, treeIdSchema, heading, page(), require, responsive()

### Community 30 - "pnpm-workspace.yaml"
Cohesion: 0.38
Nodes (6): migrateTree(), sameShape(), upgradeNode(), legacyTreeDocumentSchema, TreeNode, ComponentRegistry

### Community 31 - "scripts"
Cohesion: 0.33
Nodes (6): scripts, build, dev, test, test:e2e, typecheck

### Community 32 - "scripts"
Cohesion: 0.33
Nodes (6): scripts, build, check:deps, lint, test, typecheck

### Community 33 - "api/package.json"
Cohesion: 0.50
Nodes (3): name, private, version

## Knowledge Gaps
- **2 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `zod` connect `engine.test.mjs` to `editing.ts`, `exports`, `steps`, `PageKey`, `compilerOptions`, `api/package.json`, `snapshot.ts`, `mock-api.mjs`, `react-exports.test.mjs`, `snapshot.ts`, `api/package.json`?**
  _High betweenness centrality (0.232) - this node is a cross-community bridge._
- **Should `tree-renderer.test.mjs` be split into smaller, more focused modules?**
  _Cohesion score 0.07127882599580712 - nodes in this community are weakly interconnected._
- **Why does `react` connect `tree-renderer.test.mjs` to `steps`, `api/package.json`, `engine.test.mjs`, `policy.ts`, `snapshot.ts`, `react-exports.test.mjs`?**
  _High betweenness centrality (0.063) - this node is a cross-community bridge._
- **Should `contracts.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.07294117647058823 - nodes in this community are weakly interconnected._
- **Why does `next` connect `tree-renderer.test.mjs` to `steps`, `engine.test.mjs`, `admin/package.json`?**
  _High betweenness centrality (0.058) - this node is a cross-community bridge._
- **Should `validation.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.06666666666666667 - nodes in this community are weakly interconnected._
- **Should `package.json` be split into smaller, more focused modules?**
  _Cohesion score 0.08333333333333333 - nodes in this community are weakly interconnected._