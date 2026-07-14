import { setBranchFilter } from '../state';

export function cmdClearBranchFilter(): void {
  setBranchFilter('');
}
