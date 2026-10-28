/**
 * Kata · plain top-level expressions. Every bare line shows its value.
 */

const nums = [3, 1, 4, 1, 5, 9, 2, 6];

[...nums].sort((a, b) => a - b);
nums.filter((n) => n % 2 === 0);
nums.reduce((a, n) => a + n, 0);
'kata';
nums.length > 5 && 'long';

let total = 0;
total = 10; // assignment: skipped
total;
nums.forEach(() => {}); // a call that returns undefined stays quiet
undefined;
(x: number) => x * 2;
