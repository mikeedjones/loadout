import { output } from '../state';
import { runOp, withProgress } from '../runOp';

export async function cmdLinkDryRun(): Promise<void> {
  await withProgress('Loadout: dry-run link…', () => runOp({ dryRun: true }, (core) => core.link()));
  output.show(true);
}
