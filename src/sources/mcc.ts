// SPDX-License-Identifier: AGPL-3.0-or-later
// The merchant category code list of github.com/greggles/mcc-codes (the
// Unlicense; its descriptions are the USDA's and the IRS's), at a pinned
// commit (ADR-0002). It is only read to check and expand the hand-kept
// code to kind map (lists/mcc-kinds.json): the packs carry codes and
// kinds, never its descriptions.

import { type GetOptions, getText } from '../http.ts';

/** The commit read; moved by hand after reading its changes. */
export const MCC_COMMIT = 'df792275c567946119a8903d36dbd33e44a248bf';
export const MCC_URL = `https://raw.githubusercontent.com/greggles/mcc-codes/${MCC_COMMIT}/mcc_codes.json`;

export interface Mcc {
  mcc: string;
  description: string;
  irs: string;
}

export function parseMcc(text: string): Mcc[] {
  const rows = JSON.parse(text) as { mcc: string; edited_description?: string; irs_description?: string }[];
  return rows
    .filter((r) => /^[0-9]{4}$/.test(r.mcc))
    .map((r) => ({ mcc: r.mcc, description: r.edited_description ?? '', irs: r.irs_description ?? '' }));
}

export async function fetchMcc(options: GetOptions = {}): Promise<Mcc[]> {
  return parseMcc((await getText(MCC_URL, options)).text);
}
