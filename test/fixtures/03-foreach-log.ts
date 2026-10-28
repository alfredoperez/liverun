type Row = { category: string; amount: number };

const rows: Row[] = [
  { category: 'a', amount: 10 },
  { category: 'b', amount: 5 },
];

rows.forEach((r) => console.log(r.category, r.amount));

console.log('total:', rows.reduce((s, r) => s + r.amount, 0));
console.log(rows[0]);
