import { expect, test } from 'bun:test';
import { readGrep } from '../src/core/ops/get-page-slice.ts';

async function* stream(text: string) {
  yield Buffer.from(text);
}

const first = { line_start: 1, line_end: 1, match_starts: [1], text: 'x' };
const separate = 'x\n\ngap\n\n😀x';

test.each([
  { layout: 'separate blocks', page: separate, budget: 2 },
  { layout: 'a merged block', page: 'x\n\n😀x', budget: 4 },
])('grep omits the second match in $layout when its first character cannot fit', async ({ page, budget }) => {
  const result = await readGrep(stream(page), 'x', 0, budget, text => text);
  expect(result).toMatchObject({
    chars: 1,
    truncated: true,
    grep: { total_matches: 2, returned_matches: 1, omitted_matches: 1, blocks: [first] },
  });
});

test('grep returns both matches when both paragraphs fit exactly', async () => {
  const result = await readGrep(stream(separate), 'x', 0, 4, text => text);
  expect(result).toMatchObject({
    chars: 4,
    truncated: false,
    grep: {
      total_matches: 2, returned_matches: 2, omitted_matches: 0,
      blocks: [first, { line_start: 5, line_end: 5, match_starts: [5], text: '😀x' }],
    },
  });
});
