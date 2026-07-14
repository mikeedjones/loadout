import * as vscode from 'vscode';
import { branchFilter, setBranchFilter } from '../state';

export async function cmdFilterBranches(): Promise<void> {
  const value = await vscode.window.showInputBox({
    prompt: 'Filter branches by name (substring, case-insensitive). Leave empty to clear.',
    placeHolder: 'e.g. frontend',
    value: branchFilter,
  });
  if (value === undefined) return; // cancelled, leave the filter as-is
  setBranchFilter(value);
}
