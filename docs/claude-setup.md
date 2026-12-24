## Claude Code permissions ([.claude/settings.json](../.claude/settings.json))

- Allowed: reads inside the repo, the gate commands (`pnpm install --frozen-lockfile`,
  `typecheck`, `lint`, `check:deps`, `test`, `build`, admin `typecheck` and `test`),
  exact read-only `git status/diff/log/show/branch` forms, `git diff origin/main...<rev>`
  (not with `--output` or `--no-index`), `git fetch origin`, `git worktree list`, and
  gate worktrees named `~/.t3/worktrees/cms-core/gate-*`. `git diff --no-index`,
  `--output` and branch delete/rename are not allowed.
- Pushes: only `git push [-u] origin <prefix>/<name>` for `chore/`, `feat/`, `fix/`,
  `docs/` and `test/` is allowed, so automation can push feature branches. Because a
  permission pattern cannot name a branch without also matching a tail, the deny list
  removes the risky tails: any dash option after the first argument (`-f`, `-d`, `-o`,
  `--force`, `--repo`, including clusters such as `-fu`), any refspec colon,
  `+refspec`, `main`/`master`, `--delete`, `--mirror`, `--all` and every `--*` first
  option. Branch names containing `main` or `master` are also denied, as are a second
  refspec after the branch, `HEAD*` and `refs/*` arguments. Any other `git push` is not
  allowed silently. These glob rules are best-effort: a permission pattern cannot
  express "exactly one refspec", and Read denies do not cover every Bash reader
  (`cat`, `sed`, scripts). The real guards are server-side branch protection on `main`
  and human review of every PR.
- Secrets: denied reads cover `~/.t3/userdata`, `runtime` and `caches`, `~/.t3` auth,
  token and secret files, `~/tg-fallback`, `~/.config/cms-core/db.env`, `~/.ssh`,
  `~/.aws`, `~/.config/gh`, `~/.claude/.credentials*`, `~/.vercel`, `~/.config/render`,
  `~/.netrc`, `.env*`, and token/secret/credential/key/`.pem` files. **`~/.t3/worktrees`,
  `~/.t3/locks` and `~/.t3/bin` stay usable** (decision 24 Nov 2026): T3 worktrees live
  under `~/.t3/worktrees/`, so a blanket `~/.t3/**` deny would block every T3 worktree.
  Token and secret rules match file names (`token.json`, `*_token`, `secrets.*`,
  `credentials*`), not directory names such as worktree slugs. Path rules use
  `Read(...)`, which Claude Code also applies to Grep and Glob.
- Worktree rules use the literal `~/` form
  (`git worktree add --detach ~/.t3/worktrees/cms-core/gate-<sha> origin/main`); `..`
  in those commands is denied.
- Deploys (`vercel --prod`, `render deploy`, `launchctl kickstart/restart/...`) are
  denied; other `vercel`, `render` and `launchctl` use, browser e2e
  (`test:e2e`, `playwright`), edits to `.claude/**` and edits to `.agents/**` ask first.
  The Playwright and e2e ask rules (`pnpm test:e2e*`, `pnpm playwright*`, `pnpm * playwright*`,
  `npx playwright*`, `npm * test:e2e*`, `playwright*`, `*node_modules/.bin/playwright*`) are
  best-effort globs that match command text; they do not catch every way to run Playwright.
- Trade-off: `Read(~/.t3/userdata/**)` also blocks T3 chat attachments in
  `~/.t3/userdata/attachments`. Deny wins over allow, so there is no carve-out; paste
  the needed content or copy it into the worktree instead.