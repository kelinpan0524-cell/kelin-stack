import { isDeepStrictEqual as equal } from 'node:util';

const sorted = ids => [...ids].sort();

export function exportSignatures({input:{rows,filter},ids,faults}) {
  const select = group => rows.filter(row => !group || row.group === group).map(row => row.id);
  const selected = select(filter);
  if (!equal(sorted(selected), sorted(ids))) throw new Error('Invalid frozen export');
  const signatures = new Map([['normal',sorted(ids)]]);
  const variants = new Map([
    ['truncate',selected.slice(0,1)],
    ['duplicate',selected.length < 2 ? selected : [selected[0],selected[0],...selected.slice(2)]],
    ['wrong-filter',select(filter === 'A' ? 'B' : 'A')],
  ]);
  for (const name of faults) {
    const expected = variants.get(name);
    if (!expected || [...signatures.values()].some(other => equal(other,sorted(expected)))) throw new Error('Indistinguishable export fault');
    signatures.set(name,sorted(expected));
  }
  return signatures;
}

export function assertExport(data, feature, { input, columns, ids }, expected = sorted(ids)) {
  if (data?.feature !== feature || !equal(data.columns, columns) || data.filter !== input.filter
      || !Array.isArray(data.ids) || !data.ids.every(id => typeof id === 'string' && id.length)) return 'INVALID_ARTIFACT';
  const actual = sorted(data.ids);
  if (equal(actual,sorted(ids))) return 'PASS';
  return equal(actual,expected) ? 'MULTISET_MISMATCH' : 'UNEXPECTED_MULTISET';
}
