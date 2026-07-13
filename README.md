# Loadout (VS Code extension)

Symlinks developer-specific files — agent definitions, skills, prompts — from
branches of a separate "tooling" repo into your project. Browse any branch,
toggle individual files on or off (mixing files from multiple branches at
once), and link/clean from the sidebar.

## Usage

Clone your tooling repo into a gitignored `loadout/` folder in your project
root:

```bash
git clone <your-tooling-repo-url> loadout/
```

Add `.md` files, skills, etc. to `loadout/repo`, mirroring your project's
layout:

```
loadout/
├── repo/
│   ├── <AGENTS>
│   │   └── AGENTS.md          # remapped to ./CLAUDE.md
│   └── backend/<AGENTS>/skills/my-skill/SKILL.md
└── ...
```

No tooling repo yet? Run **Loadout: Initialize…** (or `loadout init`) to
scaffold one.

Loadout auto-detects the tooling repo and project root by structure (a git
repo with a root `repo/` dir on some branch). Use **Browse branches** in the
sidebar to tick files on/off — that's the only way to change the selection;
files from any number of branches can be active at once. Each is read from an
on-demand git worktree (`.loadout/worktrees/`).

**Clashes**: if two selected files remap to the same destination (e.g. two
branches each have a root `AGENTS.md`), neither is linked. Untick one to
resolve it — see the output channel or the warning icon in **Selection**.

**Gitignore**: a file only links if its destination matches a glob in your
project's root `.gitignore`. If not, the sidebar offers **Add to .gitignore &
retry** (or pass `-g`/`--fix-gitignore` on the CLI).

### Multiple skills repos

Configure `loadout.repos` in `settings.json` to link **several** tooling repos
into the same project at once, each under its own destination subpath:

```jsonc
"loadout.repos": [
  { "name": "backend-skills", "workspaceRoot": "/abs/path/to/backend-loadout", "destPrefix": "backend" },
  { "name": "frontend-skills", "workspaceRoot": "/abs/path/to/frontend-loadout", "destPrefix": "frontend" }
]
```

With more than one repo configured, **Browse branches** gains a repo level
above branches, and **Selection** entries are labeled `repo · branch:src`.
Destinations can still collide across repos (e.g. two repos both using the
default empty `destPrefix`) — this is reported as a `CONFLICT` exactly like a
same-repo clash, naming both repos, and neither side links until resolved.

Each repo entry can also override where *specific* files/skills land, ahead
of its own `destPrefix`:

```jsonc
"pathOverrides": [
  { "match": "skills/my-skill", "destPrefix": "somewhere/else" }
]
```

`match` is an exact source path or a directory prefix (relative to the
branch's `repo/` dir) — the first matching entry wins. For a one-off change
to a single already-selected file, use **Set destination…** from its context
menu in the sidebar instead of editing settings — it lets you type (or clear)
a full destination path for just that file, which is also how you resolve a
clash by moving one side out of the way.

Leaving `loadout.repos` empty keeps today's single-repo behavior
(`loadout.workspaceRoot` / auto-detection) unchanged.

## Settings

| Setting | Meaning |
| --- | --- |
| `loadout.workspaceRoot` | Path to the tooling repo. Empty ⇒ auto-detected. Ignored when `loadout.repos` is non-empty. |
| `loadout.repoRoot` | Path to the target project repo. Empty ⇒ first workspace folder. |
| `loadout.repos` | Configure multiple skills repos at once — see above. Each entry: `name`, `workspaceRoot`, `destPrefix`, `agentsDir`, `agentsMdFile`, `pathOverrides`. |

## CLI

`bin/loadout` works standalone — no extension required. It only ever deals
with one tooling repo per invocation; `loadout.repos`, per-repo
`pathOverrides`, and the interactive "Set destination…" override are
extension-only:

```
loadout enable  <branch> [src]   add a file (or every file) to the selection, then sync
loadout disable <branch> [src]   remove a file (or every file) from the selection, then sync
loadout link                     re-sync symlinks from the current selection
loadout list    <branch>         list a branch's files and enabled state
loadout clean                    remove all links
loadout status                   show selection and linked files
loadout init                     scaffold a new tooling repo
loadout help
```

Options: `-n` dry run, `-f` force-overwrite, `-a`/`-c` rename
`<AGENTS>`/`AGENTS.md`, `-r`/`-w` target/tooling repo paths, `-j`/`--json`,
`-g`/`--fix-gitignore`.

## Development

```bash
npm install
npm test          # compiles, then runs unit + integration tests
npm run compile   # or npm run watch
```

Build and install the extension:

```bash
npx --yes @vscode/vsce package --allow-missing-repository --skip-license -o loadout.vsix
code --install-extension loadout.vsix --force
```
