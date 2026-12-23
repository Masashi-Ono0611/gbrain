import { expect, test } from 'bun:test';
import { emptyFenceBlock } from '../src/core/generations/fence.ts';
import { preserveDbOnlyBodyFences } from '../src/core/page-state/db-only-fences.ts';

const facts = emptyFenceBlock('facts').trimEnd();
const takes = emptyFenceBlock('takes').trimEnd();
const stored = { body: ['Original prose.', facts, takes].join('\n\n'), tail: '' };

test.each([
  ['## Takes', takes, facts],
  ['## Facts', facts, takes],
])('reimport reuses a final %s heading with both stored sections', (heading, first, second) => {
  const incoming = { body: `Edited prose.\n\n${heading}`, tail: '' };
  const { body } = preserveDbOnlyBodyFences(incoming, stored);
  expect(body).toBe(['Edited prose.', first, second].join('\n\n'));
});
