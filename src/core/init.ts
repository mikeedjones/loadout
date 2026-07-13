// Scaffolds a new tooling repo: onboarding a project today otherwise means
// several manual steps (clone the tooling repo into a gitignored folder,
// hand-create the repo/ layout, remember to gitignore the right files).
// Idempotent and non-destructive — safe to re-run, and never overwrites an
// existing repo/ tree. Deliberately leaves everything uncommitted afterward:
// scaffolding files appearing as untracked changes for the user to review
// and commit themselves is safer than an auto-commit.
//
// Not a LlmWorkspaceCore method, since workspaceDir may not exist yet — the
// constructor's existing-path validation doesn't apply here.

import * as fs from 'fs';
import * as path from 'path';

import { gitInit } from './gitPlumbing';
import { ensurePatterns } from './gitignore';
import { WorkspaceEvent } from './types';

const STATE_FILE_PATTERNS = [
  '.llm-workspace/',
  '.llm-workspace.selection',
  '.llm-workspace.manifest',
  '.llm-workspace.current',
];

export interface InitToolingOptions {
  workspaceDir: string;
  repoRoot: string;
  dryRun?: boolean;
}

export async function initTooling(opts: InitToolingOptions): Promise<{ events: WorkspaceEvent[] }> {
  const { workspaceDir, repoRoot, dryRun } = opts;
  const events: WorkspaceEvent[] = [];

  if (!fs.existsSync(path.join(workspaceDir, '.git'))) {
    if (dryRun) {
      events.push({ type: 'DRY', text: `git init ${workspaceDir}` });
    } else {
      fs.mkdirSync(workspaceDir, { recursive: true });
      await gitInit(workspaceDir);
      events.push({ type: 'INFO', text: `initialized tooling repo at ${workspaceDir}` });
    }
  }

  const repoDir = path.join(workspaceDir, 'repo');
  if (!fs.existsSync(repoDir)) {
    const agentsFile = path.join(repoDir, '<AGENTS>', 'AGENTS.md');
    if (dryRun) {
      events.push({ type: 'DRY', text: `create ${agentsFile}` });
    } else {
      fs.mkdirSync(path.dirname(agentsFile), { recursive: true });
      fs.writeFileSync(agentsFile, '# AGENTS.md\n');
      events.push({ type: 'INFO', text: `created ${path.relative(workspaceDir, agentsFile)}` });
    }
  }

  const { added } = await ensurePatterns(repoRoot, STATE_FILE_PATTERNS, dryRun);
  if (added.length) {
    events.push({ type: 'INFO', text: `added to .gitignore: ${added.join(', ')}` });
  }

  return { events };
}
