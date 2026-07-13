# LLM Workspace (VS Code extension)

A visual control panel for `llm-workspace`, that
symlinks developer-specific files — agent definitions, skills, prompts — from branches of
a separate "tooling" repo into your project. It shows the active file selection, lets you
browse any branch and toggle individual `skills/CLAUDE.md` files on or off — mixing files
from multiple branches at once — and provides quick access to link/clean.

## Usage

Clone your tooling repo into a gitignored folder called `llm-workspace` in the root of
your project:

```bash
git clone <your-tooling-repo-url> llm-workspace/
```

Then add `.md` files, skills, and other LLM-support content to `llm-workspace/repo`. The
`repo/` layout mirrors your project's root, e.g.:

```
llm-workspace/
├── repo/
│   ├── <AGENTS>
|   |   └── AGENTS.md # root-level AGENTS.md — remapped to ./CLAUDE.md
│   ├── backend/
|   |   ├── <AGENTS>
|   |   |   └── skills/my-skill/SKILL.md
|   |   └── ...
│   └── frontend/
|       ├── <AGENTS>
|       |    └── skills/my-other-skill/SKILL.md
|       └── apps/my-app/<AGENTS>
|                          └── skills/my-third-skill/SKILL.md
└── ...
```

Don't have a tooling repo yet? Run **LLM Workspace: Initialize…** (or `llm-workspace init`
from a terminal) to scaffold one — see "init: scaffolding a new tooling repo" below.

The extension automatically detects the tooling repo and your project's root by their
structural shape (a git repo where some branch has a root `repo/` dir, checked out as a
nested `llm-workspace` folder or opened directly) and shows the active selection in the
sidebar. Click a file to open it, or use the toolbar actions to link, clean, or refresh.

Which files are linked is tracked as an explicit **selection**, independent of any one
branch's checkout — files from any number of branches can be active side by side, and
each is read from that branch via an on-demand git worktree (`.llm-workspace/worktrees/`).
There's exactly one way to change what's selected: **Browse branches** in the sidebar,
where you expand any branch and tick individual files on or off, or use the per-branch
select-all/deselect-all icons for the whole-branch case. A fresh clone starts with
nothing linked.

### Handling clashes

Because files can now come from any number of branches at once, two selected files
can legitimately land on the same destination — most commonly two branches each
providing their own root `AGENTS.md` (or any other repeated filename), where both
would remap to the same `CLAUDE.md`. This is detected before anything is written:

- **Neither file is linked.** The tool never silently picks a winner — both sides
  of the clash are left unlinked (an existing link at that path is removed, not
  overwritten with a guess) until you resolve it.
- **It's reported as `CONFLICT <dest> (branchA:srcA, branchB:srcB)`** in the LLM
  Workspace output channel, naming exactly which two selections collided.
- **The sidebar flags it too**: an entry in **Selection** that's ticked but not
  actually linked because of a real clash shows a warning icon, with a
  tooltip pointing at it. (A ticked-but-unlinked entry for any other reason —
  most commonly just having run Clean, which removes links without touching
  the selection — shows a plainer "needs syncing" icon instead, so it doesn't
  look like something's wrong when nothing is.) Toggling a file that results
  in a clash also shows a warning-styled notification instead of the usual
  "done" message.
- **To resolve it**, untick one of the two conflicting entries (in Selection or
  under Browse branches) — or run `llm-workspace disable <branch> <src>` from
  the CLI. The clash disappears and the remaining file links normally on the
  next sync.

### Missing `.gitignore` patterns

A selected file only ever links if its remapped destination matches a glob in your
project's *root* `.gitignore` (so the symlinks never show up in `git status`). A file
that doesn't yet have one is skipped rather than linked, and the sidebar's warning toast
offers **Add to .gitignore & retry** — which appends an exact pattern for the missing
path(s) and re-syncs immediately. From the CLI, pass `-g`/`--fix-gitignore` to `link` or
`enable` to do the same in one command.

## Features

- **Sidebar** (Activity Bar → _LLM Workspace_) — two separate panels, stacked
  vertically, each with its own independent expand/collapse state:
  - **Selection** — every currently-selected file, with its source branch and
    path shown as a description. Click to open it; untick its checkbox to
    disable it (`llm-workspace disable <branch> <src>`). A file that's ticked
    but shows a warning icon instead of opening is a clash — see below. Its
    title bar also has the 🚀 **Initialize…** action (see below). If the
    tooling/target repo can't be resolved, this panel (and Browse branches)
    shows the error directly — click it to open the full message in the
    output channel.
  - **Browse branches** — expand any branch to see its files; ticking one
    enables it (`llm-workspace enable <branch> <src>`) alongside whatever
    else is already selected, from that branch or any other. This is the
    only way to change the selection — there's no separate "switch branch"
    action that replaces it wholesale. Hover a branch row for two icons: ✓✓
    **select all** enables every file in that branch in one go
    (`llm-workspace enable <branch>`, no src — merged into the existing
    selection), and ✗✗ **deselect all** removes every currently-selected
    file from that branch (`llm-workspace disable <branch>`, no src),
    leaving other branches' selections alone. Use the filter icon (🔍) in
    the panel's title bar to narrow the branch list by name — handy once
    there are more than a handful; the ⊘ icon next to it clears the filter.
  Keeping these as separate panels (rather than nested items in one tree)
  means ticking a file in Browse branches never shifts Browse branches itself
  out from under your cursor — each panel's own expand state is unaffected by
  what the others are doing.
- **Status bar**: click it for the actions quick-pick (Link, Link (dry run),
  Clean, Refresh, Show output).
- **Command Palette**: every action above, plus **Link (force)**, is also
  registered as an `LLM Workspace: …` command.
- All output is streamed to the **LLM Workspace** output channel.

## Settings

| Setting                      | Default   | Meaning                                                                                                                     |
| ----------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `llmWorkspace.workspaceRoot`  | _(empty)_ | Absolute path to the tooling repo (a checkout with a `repo/` dir on each branch). Empty ⇒ auto-detected from the open workspace folders. |
| `llmWorkspace.repoRoot`       | _(empty)_ | Absolute path to the target project repo, where linked files land. Empty ⇒ first workspace folder.                          |

## CLI

`bin/llm-workspace` also works standalone from a terminal — the extension calls the same
logic in-process, but you don't need the extension to use it.

```
Usage:
  llm-workspace enable  <branch> [src]  [opts]   add one file to the
                                                  selection (every file in
                                                  <branch> if [src] is
                                                  omitted), then sync
  llm-workspace disable <branch> [src]  [opts]   remove one file from the
                                                  selection (every selected
                                                  file in <branch> if [src]
                                                  is omitted), then sync
  llm-workspace link            [opts]   re-sync symlinks from the current
                                          selection
  llm-workspace list    <branch>         list a branch's files and whether
                                          each is enabled
  llm-workspace clean           [opts]   remove all links we created
  llm-workspace status                   show the current selection and
                                          linked files
  llm-workspace init             [opts]   scaffold a new tooling repo
  llm-workspace help
```

There's no `switch` command and no notion of a single "current branch" — enable/disable
(including whole-branch select-all/deselect-all) is the only way to change the selection,
in the CLI as well as the sidebar.

Options: `-n` (dry run), `-f` (force-overwrite), `-a NAME`/`-c NAME` (rename the
`<AGENTS>` dir / `AGENTS.md` files), `-r REPO`/`-w WORKSPACE` (target repo / tooling repo
paths — default to the current directory and its parent, respectively; run the CLI from
inside the tooling repo checkout, or pass both explicitly), `-j`/`--json` (print exactly
one JSON value to stdout and nothing else — for scripting), `-g`/`--fix-gitignore` (see
above).

### `init`: scaffolding a new tooling repo

`llm-workspace init` (run from your project's root) sets up a tooling repo at
`./llm-workspace` — `git init`s it if it isn't already a repo, creates
`repo/<AGENTS>/AGENTS.md` if `repo/` doesn't already exist (never overwrites), and adds
the tool's internal state-file patterns to your project's root `.gitignore`. It's
idempotent and leaves everything uncommitted — review and commit the scaffolded files
yourself. `-w`/`-r` work the same as elsewhere if you want a non-default layout.

## Extension development

The extension (`src/`) and the CLI it runs in-process (`src/cli.ts`, `src/core/`) are
both TypeScript, compiled together to `out/` — the `.vsix` only ever bundles the compiled
output, never `src/`. `bin/llm-workspace` is a small hand-written stub that just invokes
the compiled CLI; it isn't itself compiled from TypeScript.

```bash
npm install        # once
npm test           # compiles first (pretest), then runs unit tests for
                    # core/format/cli logic (src/**/*.spec.ts) plus
                    # integration tests that spawn the compiled
                    # bin/llm-workspace against scratch git fixtures
                    # (test/**/*.spec.ts)
npm run compile     # or `npm run watch` while iterating
```

### Build & install

```bash
npx --yes @vscode/vsce package --allow-missing-repository --skip-license -o llm-workspace.vsix
code --install-extension llm-workspace.vsix --force
```

Packaging runs `npm run compile` automatically (via `vscode:prepublish`), so
`out/` is always fresh in the `.vsix`. Then **Reload Window**. To rebuild
after changes, re-run both commands.
