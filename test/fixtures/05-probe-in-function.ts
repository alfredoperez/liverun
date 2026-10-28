// `//?` inside a function reports on every call.

function slugify(title: string): string {
  const lower = title.trim().toLowerCase(); //?
  return lower.replace(/\s+/g, '-'); //?
}

slugify('Hello World');
slugify('  Two  Sums ');
slugify('kata');
