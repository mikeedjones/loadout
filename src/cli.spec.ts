import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { parseArgv, main } from './cli';
import { GitFixture } from '../test/gitFixture';

describe('parseArgv', () => {
  it('errors on an unrecognized bare command (no more bare-branch/switch shorthand)', () => {
    const res = parseArgv(['branchA']);
    assert.equal(res.ok, false);
    if (res.ok) return;
    assert.match(res.error, /unknown command: branchA/);
  });

  it('parses an explicit command with positional args', () => {
    const res = parseArgv(['enable', 'branchA', 'AGENTS.md']);
    assert.ok(res.ok);
    if (!res.ok) return;
    assert.equal(res.args.command, 'enable');
    assert.deepEqual(res.args.positional, ['branchA', 'AGENTS.md']);
  });

  it('defaults to help with no arguments', () => {
    const res = parseArgv([]);
    assert.ok(res.ok);
    if (!res.ok) return;
    assert.equal(res.args.command, 'help');
  });

  it('accepts flags interspersed anywhere among positionals', () => {
    const res = parseArgv(['-n', 'enable', '-f', 'branchA', 'AGENTS.md', '-j']);
    assert.ok(res.ok);
    if (!res.ok) return;
    assert.equal(res.args.command, 'enable');
    assert.deepEqual(res.args.positional, ['branchA', 'AGENTS.md']);
    assert.equal(res.args.dryRun, true);
    assert.equal(res.args.force, true);
    assert.equal(res.args.json, true);
  });

  it('consumes the following argument as the value for -a/-c/-r/-w', () => {
    const res = parseArgv(['-a', '.codex', '-c', 'AGENT.md', '-r', '/repo', '-w', '/ws', 'status']);
    assert.ok(res.ok);
    if (!res.ok) return;
    assert.equal(res.args.agentsDir, '.codex');
    assert.equal(res.args.agentsMdFile, 'AGENT.md');
    assert.equal(res.args.repoRoot, '/repo');
    assert.equal(res.args.workspaceDir, '/ws');
    assert.equal(res.args.command, 'status');
  });

  it('recognizes both -j/--json and -g/--fix-gitignore long forms', () => {
    const res = parseArgv(['link', '--json', '--fix-gitignore']);
    assert.ok(res.ok);
    if (!res.ok) return;
    assert.equal(res.args.json, true);
    assert.equal(res.args.fixGitignore, true);
  });

  it('treats -h/--help as the help command regardless of position', () => {
    const a = parseArgv(['-h']);
    const b = parseArgv(['enable', '--help']);
    assert.ok(a.ok && a.args.command === 'help');
    assert.ok(b.ok && b.args.command === 'help');
  });

  it('errors on an unknown option', () => {
    const res = parseArgv(['--nonsense']);
    assert.equal(res.ok, false);
    if (res.ok) return;
    assert.match(res.error, /unknown option: --nonsense/);
  });

  it('errors when a value-taking option is missing its value', () => {
    const res = parseArgv(['-r']);
    assert.equal(res.ok, false);
  });

  it('carries the json flag into a parse error when -j appeared before the bad option', () => {
    const res = parseArgv(['-j', '--nonsense']);
    assert.equal(res.ok, false);
    if (res.ok) return;
    assert.equal(res.json, true);
  });
});

describe('main', () => {
  function capture(): { stdout: string[]; stderr: string[]; restore: () => void } {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const origOut = process.stdout.write.bind(process.stdout);
    const origErr = process.stderr.write.bind(process.stderr);
    (process.stdout.write as any) = (chunk: any) => { stdout.push(String(chunk)); return true; };
    (process.stderr.write as any) = (chunk: any) => { stderr.push(String(chunk)); return true; };
    return {
      stdout,
      stderr,
      restore: () => {
        process.stdout.write = origOut;
        process.stderr.write = origErr;
      },
    };
  }

  let fx: GitFixture;
  beforeEach(() => { fx = new GitFixture(); });
  afterEach(() => fx.cleanup());

  it('prints usage and exits 0 for help', async () => {
    const cap = capture();
    let code: number;
    try {
      code = await main(['-h']);
    } finally {
      cap.restore();
    }
    assert.equal(code, 0);
    assert.match(cap.stdout.join(''), /Usage:/);
  });

  it('prints exactly one JSON value on stdout for a JSON-mode status call', async () => {
    const cap = capture();
    let code: number;
    try {
      code = await main(['-w', fx.workspaceDir, '-r', fx.repoDir, '-j', 'status']);
    } finally {
      cap.restore();
    }
    assert.equal(code, 0);
    assert.equal(cap.stderr.length, 0);
    assert.equal(cap.stdout.length, 1);
    const parsed = JSON.parse(cap.stdout[0]);
    assert.equal(parsed.repoRoot, fx.repoDir);
  });

  it('reports a JSON error object with a nonzero exit code and nothing on stderr', async () => {
    const cap = capture();
    let code: number;
    try {
      code = await main(['-w', fx.workspaceDir, '-r', fx.repoDir, '-j', 'enable']);
    } finally {
      cap.restore();
    }
    assert.notEqual(code, 0);
    assert.equal(cap.stderr.length, 0);
    const parsed = JSON.parse(cap.stdout[0]);
    assert.match(parsed.error, /enable requires a branch/);
  });

  it('consolidate bundles only linked files into a new branch, skipping unresolved clashes', async () => {
    fx.addBranch('branchA', { 'AGENTS.md': '# a\n' });
    fx.addBranch('branchB', { 'AGENTS.md': '# b\n' }); // clashes with branchA on .claude/CLAUDE.md
    fx.addBranch('branchC', { 'notes/readme.txt': '# notes\n' });

    const cap = capture();
    let code: number;
    try {
      code = await main(['-w', fx.workspaceDir, '-r', fx.repoDir, 'enable', 'branchA', 'AGENTS.md']);
      assert.equal(code, 0);
      code = await main(['-w', fx.workspaceDir, '-r', fx.repoDir, 'enable', 'branchB', 'AGENTS.md']);
      assert.equal(code, 0);
      code = await main(['-w', fx.workspaceDir, '-r', fx.repoDir, '-g', 'enable', 'branchC', 'notes/readme.txt']);
      assert.equal(code, 0);
      code = await main(['-w', fx.workspaceDir, '-r', fx.repoDir, 'consolidate', 'combined']);
    } finally {
      cap.restore();
    }
    assert.equal(code, 0);
    assert.match(cap.stdout.join(''), /CONSOLIDATE combined \(1 file\)/);

    assert.equal(
      execFileSync('git', ['-C', fx.workspaceDir, 'show', 'combined:repo/notes/readme.txt'], { encoding: 'utf8' }).trim(),
      '# notes'
    );
    assert.equal(
      execFileSync('git', ['-C', fx.workspaceDir, 'ls-tree', 'combined', '--', 'repo/AGENTS.md'], { encoding: 'utf8' }).trim(),
      ''
    );
  });

  it('-g/--fix-gitignore adds a missing pattern and relinks in the same invocation', async () => {
    // A plain file whose destRel isn't covered by the fixture's default
    // ".claude"/"CLAUDE.md" root .gitignore patterns.
    fx.addBranch('branchA', { 'notes/readme.txt': '# notes\n' });
    const cap = capture();
    let code: number;
    try {
      code = await main(['-w', fx.workspaceDir, '-r', fx.repoDir, '-g', 'enable', 'branchA', 'notes/readme.txt']);
    } finally {
      cap.restore();
    }
    assert.equal(code, 0);
    const out = cap.stdout.join('');
    assert.match(out, /added to \.gitignore/);
    assert.match(out, /LINK notes\/readme\.txt/);
  });
});
