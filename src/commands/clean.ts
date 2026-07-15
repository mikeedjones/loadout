import * as vscode from 'vscode';
import { refreshStatus } from '../state';
import { runOp, withProgress } from '../runOp';
import { reportResult } from './shared';

export async function cmdClean(): Promise<void> {
  const pick = await vscode.window.showWarningMessage(
    'Remove every symlink loadout created? Your real files are untouched.',
    { modal: true }, 'Clean'
  );
  if (pick !== 'Clean') return;
  const res = await withProgress('Loadout: cleaning…', () => runOp({}, (core) => core.clean()));
  await refreshStatus();
  reportResult('clean', res);
}
