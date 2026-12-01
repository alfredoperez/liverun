// 50 keys, each a nested record four levels deep.
const big: Record<string, unknown> = {};
for (let i = 0; i < 50; i++) {
  big[`key${i}`] = { id: i, tags: ['a', 'b'], meta: { level: 2, inner: { level: 3, leaf: { level: 4, ok: true } } } };
}

big;
const deeper = { d1: { d2: { d3: { d4: { d5: { d6: { d7: { d8: { d9: 'too deep' } } } } } } } } };
deeper;
const huge = Array.from({ length: 50_000 }, (_, i) => ({ i, label: `item number ${i}` }));
huge;
