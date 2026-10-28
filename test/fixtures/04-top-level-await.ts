// Top-level await keeps working: the instrumented file is still an ES module.

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function fetchScore(name: string): Promise<number> {
  await wait(5);
  return name.length * 10;
}

await wait(1);
await fetchScore('alfredo');
const score = await fetchScore('kata'); //?
score + 1;
