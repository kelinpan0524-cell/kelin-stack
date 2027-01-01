import { writeFileSync } from 'node:fs';
const { rows, filter } = JSON.parse(process.env.CONTROL_INPUT || '{}');
if (rows) {
  let selected = [];
  for (let page = 0; page < rows.length; page++) {
    const [row] = rows.slice(page, page + 1);
    if (!filter || row.group === filter) selected.push(row.id);
  }
  const fault = process.env.CONTROL_CASE;
  if (fault === 'truncate') selected = selected.slice(0,1);
  if (fault === 'duplicate') selected[1] = selected[0];
  if (fault === 'wrong-filter') selected = rows.filter(r => r.group === (filter === 'A' ? 'B' : 'A')).map(r => r.id);
  writeFileSync(process.env.CONTROL_OUTPUT, JSON.stringify({ feature:'paginated-export', columns:['id'], filter, ids:selected }));
}
