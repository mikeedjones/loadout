import * as vscode from 'vscode';

export async function cmdOpenLinkedFile(dest: string): Promise<void> {
  if (!dest) return;
  try {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(dest));
    await vscode.window.showTextDocument(doc, { preview: true });
  } catch (err: any) {
    vscode.window.showErrorMessage(`Loadout: could not open ${dest} — ${err.message}`);
  }
}
