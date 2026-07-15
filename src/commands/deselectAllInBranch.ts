import { LoadoutTreeItem, refreshStatus } from '../state';
import { runOp, withProgress } from '../runOp';
import { reportResult } from './shared';

// Deselects every currently-selected file from one branch — leaving other
// branches'/sources' selections alone.
export async function cmdDeselectAllInBranch(item: LoadoutTreeItem): Promise<void> {
  const meta = item?.loadout;
  if (!meta?.branch) return;
  const res = await withProgress(
    `Loadout: deselecting all files in ${meta.branch}…`,
    () => runOp({}, (core) => core.disable(meta.source, meta.branch))
  );
  await refreshStatus();
  reportResult(`deselect all in ${meta.branch}`, res);
}
