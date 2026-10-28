// ── 2 · distinct visitors ────────────────────────────────────────────────

type Hit = { page: string; visitor: string };

const hits: Hit[] = [
  { page: '/', visitor: 'x' },
  { page: '/', visitor: 'x' },
  { page: '/a', visitor: 'y' },
];

const byPage = new Map<string, number>();
for (const { page } of hits) {
  byPage.set(page, (byPage.get(page) ?? 0) + 1);
}

byPage;
new Set(hits.map((h) => h.visitor));
new Map<string, Set<number>>([['odd', new Set([1, 3])]]);
