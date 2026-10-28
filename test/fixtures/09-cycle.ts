type Node = { id: number; next?: Node };

const a: Node = { id: 1 };
const b: Node = { id: 2, next: a };
a.next = b;

a;
const deep = { l1: { l2: { l3: { l4: { l5: 'too deep' } } } } };
deep;
