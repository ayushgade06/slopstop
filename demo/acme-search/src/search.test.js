import assert from 'node:assert/strict';
import { test } from 'node:test';
import { search } from './search.js';

const fruits = ['apple', 'banana', 'cherry', 'grapefruit'];

test('exact substring', () => assert.deepEqual(search(fruits, 'an'), ['banana']));
test('empty query returns everything', () => assert.deepEqual(search(fruits, ' '), fruits));
