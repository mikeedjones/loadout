import * as vscode from 'vscode';
import { refreshStatus } from '../state';
import { runOp, withProgress } from '../runOp';
import { reportResult } from './shared';

export async function cmdLinkForce(): Promise<void> {
  const pick = await vscode.window.showWarningMessage(
    'Force-link overwrites any real files at link destinations. Continue?',
    { modal: true }, 'Force link'
  );
  if (pick !== 'Force link') return;
  const res = await withProgress('Loadout: force linking…', () => runOp({ force: true }, (core) => core.link()));
  await refreshStatus();
  reportResult('force link', res);
}
