import { refreshStatus, state } from '../state';
import { runOp, withProgress } from '../runOp';
import { pickBranchForSelectAll, reportResult, selectAllInBranch } from './shared';

// Link is a no-op on an empty selection — rather than leave that silent,
// falls back to asking which branch to select everything from.
export async function cmdLink(): Promise<void> {
  if (!(state.status.selection || []).length) {
    const picked = await pickBranchForSelectAll();
    if (!picked) return;
    const selectRes = await selectAllInBranch(picked.source, picked.branch);
    if (selectRes.failed) {
      await refreshStatus();
      reportResult(`select all in ${picked.branch}`, selectRes);
      return;
    }
  }
  const res = await withProgress('Loadout: linking…', () => runOp({}, (core) => core.link()));
  await refreshStatus();
  reportResult('link', res);
}
