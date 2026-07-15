// Terminal entry point: `parseArgv` is pure (no I/O) so it's cheap to unit
// test; `main` does the actual work and returns an exit code rather than
// calling `process.exit` itself, so it stays testable too.

import * as path from 'path';

import { initTooling } from './core/init';
import { LoadoutCore } from './core/workspace';
import { WorkspaceEvent } from './core/types';
import { USAGE, clashEvents, formatEventLine, formatListResult, formatStatus, summariseEvents } from './format';

const KNOWN_COMMANDS = ['link', 'clean', 'status', 'enable', 'disable', 'list', 'help', 'init', 'consolidate'] as const;
type Command = (typeof KNOWN_COMMANDS)[number];

export interface ParsedArgs {
  command: Command;
  positional: string[];
  dryRun: boolean;
  force: boolean;
  agentsDir?: string;
  agentsMdFile?: string;
  repoRoot?: string;
  workspaceDir?: string;
  json: boolean;
  fixGitignore: boolean;
}

export type ParseResult = { ok: true; args: ParsedArgs } | { ok: false; error: string; json: boolean };

// <command> [args] [options] — options may appear anywhere.
export function parseArgv(argv: string[]): ParseResult {
  let dryRun = false;
  let force = false;
  let agentsDir: string | undefined;
  let agentsMdFile: string | undefined;
  let repoRoot: string | undefined;
  let workspaceDir: string | undefined;
  let json = false;
  let fixGitignore = false;
  let cmd = '';
  const positional: string[] = [];

  const args = [...argv];
  while (args.length) {
    const a = args.shift() as string;
    switch (a) {
      case '-n':
        dryRun = true;
        break;
      case '-f':
        force = true;
        break;
      case '-a':
        if (!args.length) return { ok: false, error: 'option -a requires a value', json };
        agentsDir = args.shift();
        break;
      case '-c':
        if (!args.length) return { ok: false, error: 'option -c requires a value', json };
        agentsMdFile = args.shift();
        break;
      case '-r':
        if (!args.length) return { ok: false, error: 'option -r requires a value', json };
        repoRoot = args.shift();
        break;
      case '-w':
        if (!args.length) return { ok: false, error: 'option -w requires a value', json };
        workspaceDir = args.shift();
        break;
      case '-j':
      case '--json':
        json = true;
        break;
      case '-g':
      case '--fix-gitignore':
        fixGitignore = true;
        break;
      case '-h':
      case '--help':
        cmd = 'help';
        break;
      default:
        if (a !== '-' && a.startsWith('-')) {
          return { ok: false, error: `unknown option: ${a}`, json };
        }
        if (!cmd) cmd = a;
        else positional.push(a);
    }
  }

  if (cmd && !(KNOWN_COMMANDS as readonly string[]).includes(cmd)) {
    return { ok: false, error: `unknown command: ${cmd}`, json };
  }
  if (!cmd) cmd = 'help';

  return {
    ok: true,
    args: {
      command: cmd as Command,
      positional,
      dryRun,
      force,
      agentsDir,
      agentsMdFile,
      repoRoot,
      workspaceDir,
      json,
      fixGitignore,
    },
  };
}

function writeLine(stream: NodeJS.WriteStream, text: string): void {
  stream.write(text.endsWith('\n') ? text : `${text}\n`);
}

function emitEvents(json: boolean, events: WorkspaceEvent[], extra?: { gitignoreAdded?: string[] }): number {
  if (json) {
    writeLine(process.stdout, JSON.stringify({ events, ...(extra?.gitignoreAdded ? extra : {}) }));
    return 0;
  }
  if (extra?.gitignoreAdded?.length) {
    writeLine(process.stdout, `added to .gitignore: ${extra.gitignoreAdded.join(', ')}`);
  }
  for (const e of events) {
    const { stream, text } = formatEventLine(e);
    writeLine(stream === 'stdout' ? process.stdout : process.stderr, text);
  }
  return 0;
}

function emitResult(json: boolean, data: unknown, text: string): number {
  writeLine(process.stdout, json ? JSON.stringify(data) : text);
  return 0;
}

function fail(json: boolean, message: string, code = 1): number {
  if (json) {
    writeLine(process.stdout, JSON.stringify({ error: message }));
  } else {
    writeLine(process.stderr, `error: ${message}`);
  }
  return code;
}

// Runs a sync-shaped core operation (link/enable). When -g/--fix-gitignore is
// set and the pass leaves any NOT_GITIGNORED skips behind, adds the missing
// patterns and re-runs the same operation once more so the newly-ignored
// files link immediately.
async function runSyncOp(
  core: LoadoutCore,
  fixGitignore: boolean,
  op: () => Promise<{ events: WorkspaceEvent[] }>
): Promise<{ events: WorkspaceEvent[]; gitignoreAdded?: string[] }> {
  const first = await op();
  if (!fixGitignore) return first;

  const notGitignored = first.events.filter(
    (e): e is Extract<WorkspaceEvent, { type: 'SKIP' }> => e.type === 'SKIP' && e.code === 'NOT_GITIGNORED'
  );
  if (!notGitignored.length) return first;

  const { added } = await core.fixGitignore(notGitignored.map((e) => e.destRel));
  const second = await op();
  return { events: [...first.events, ...second.events], gitignoreAdded: added };
}

export async function main(argv: string[]): Promise<number> {
  const parsed = parseArgv(argv);
  if (!parsed.ok) {
    return fail(parsed.json, parsed.error, 2);
  }
  const args = parsed.args;

  if (args.command === 'help') {
    writeLine(process.stdout, args.json ? JSON.stringify({ usage: USAGE }) : USAGE);
    return 0;
  }

  if (args.command === 'init') {
    const workspaceDir = args.workspaceDir || path.join(process.cwd(), 'loadout');
    const repoRoot = args.repoRoot || process.cwd();
    try {
      const { events } = await initTooling({ workspaceDir, repoRoot, dryRun: args.dryRun });
      return emitEvents(args.json, events);
    } catch (err: any) {
      return fail(args.json, err.message || String(err));
    }
  }

  const workspaceDir = args.workspaceDir || process.cwd();
  const repoRoot = args.repoRoot || path.resolve(workspaceDir, '..');

  // The CLI only ever deals with one tooling repo per invocation — multiple
  // repo sources are an extension-only concept (see loadout.repos) — so it
  // just wraps that one checkout as the sole source LoadoutCore needs.
  const SOURCE = 'default';

  // The CLI's own <AGENTS>/AGENTS.md convention, independent of
  // LoadoutCore's pathRules (which has no built-in default): -a/-c let you
  // rename either side, but the convention itself always applies here.
  const pathRules = [
    { match: '<AGENTS>', replace: args.agentsDir ?? '.claude' },
    { match: 'AGENTS\\.md$', replace: args.agentsMdFile ?? 'CLAUDE.md' },
  ];

  let core: LoadoutCore;
  try {
    core = new LoadoutCore({
      repoRoot,
      sources: [{ name: SOURCE, workspaceDir, pathRules }],
      dryRun: args.dryRun,
      force: args.force,
    });
  } catch (err: any) {
    return fail(args.json, err.message || String(err));
  }

  try {
    switch (args.command) {
      case 'status': {
        const status = await core.status();
        return emitResult(args.json, status, formatStatus(status));
      }
      case 'list': {
        if (!args.positional.length) return fail(args.json, 'list requires a branch name', 2);
        const result = await core.list(SOURCE, args.positional[0]);
        return emitResult(args.json, result, formatListResult(result));
      }
      case 'clean': {
        const { events } = await core.clean();
        return emitEvents(args.json, events);
      }
      case 'link': {
        const { events, gitignoreAdded } = await runSyncOp(core, args.fixGitignore, () => core.link());
        return emitEvents(args.json, events, { gitignoreAdded });
      }
      case 'enable': {
        if (!args.positional.length) {
          return fail(args.json, 'enable requires a branch (and optionally a source path)', 2);
        }
        const [branch, srcRel] = args.positional;
        const { events, gitignoreAdded } = await runSyncOp(core, args.fixGitignore, () => core.enable(SOURCE, branch, srcRel));
        return emitEvents(args.json, events, { gitignoreAdded });
      }
      case 'disable': {
        if (!args.positional.length) {
          return fail(args.json, 'disable requires a branch (and optionally a source path)', 2);
        }
        const [branch, srcRel] = args.positional;
        const { events } = await core.disable(SOURCE, branch, srcRel);
        return emitEvents(args.json, events);
      }
      case 'consolidate': {
        if (!args.positional.length) return fail(args.json, 'consolidate requires a new branch name', 2);
        const { events } = await core.consolidate(SOURCE, args.positional[0]);
        return emitEvents(args.json, events);
      }
      default:
        return fail(args.json, `unknown command: ${args.command}`, 2);
    }
  } catch (err: any) {
    return fail(args.json, err.message || String(err));
  }
}

// Re-exported for callers that want the same "N link, M skip" / clash split
// the extension shows in toasts without re-importing from format.ts directly.
export { summariseEvents, clashEvents };
