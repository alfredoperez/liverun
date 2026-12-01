type User = { name: string; age: number };
const users: User[] = [
  { name: 'Ann', age: 31 },
  { name: 'Bo', age: 25 },
];

users //? $.map((u: User) => u.name)
const total = users.reduce((s, u) => s + u.age, 0); //? $ * 2
users.length //? this is just a note
users; //? $.nope.boom
users //?
