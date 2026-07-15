import { LoadoutTreeItem, refreshStatus } from '../state';
import { reportResult, selectAllInBranch } from './shared';

// Selects every file in one branch — merged into whatever else is already
// selected. Triggered by the inline icon on a branch row.
export async function cmdSelectAllInBranch(item: LoadoutTreeItem): Promise<void> {
  const meta = item?.loadout;
  if (!meta?.branch) return;
  const res = await selectAllInBranch(meta.source, meta.branch);
  await refreshStatus();
  reportResult(`select all in ${meta.branch}`, res);
}
