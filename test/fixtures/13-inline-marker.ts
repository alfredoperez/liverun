function getUser(id: number) {
  return { id, name: `user ${id}` };
}
const a = 2;
const b = 3;

getUser(/*?*/ a);
const sum = /*?*/ a + b;
const label = getUser(/*? $ * 10 */ b).name;
/*?*/ a * b;
