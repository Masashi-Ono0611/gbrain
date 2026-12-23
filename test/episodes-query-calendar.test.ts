import { expect, test } from 'bun:test';
import { validateEpisodeQuery } from '../src/core/ops/episodes.ts';

function queryBound(bound: 'since' | 'until', date: string): unknown {
  try {
    const query = validateEpisodeQuery({ remote: false }, { source_id: 'build', project: 'demo', [bound]: date });
    return query[bound];
  } catch (error) {
    return error;
  }
}

for (const [bound, time] of [['since', '00:00:00.000Z'], ['until', '23:59:59.999Z']] as const) {
  test.each(['0099-12-31', '0004-02-29', '0100-01-01'])(`episode ${bound} expands %s to its UTC day boundary`, date => {
    expect(queryBound(bound, date)).toBe(`${date}T${time}`);
  });

  test(`episode ${bound} rejects a leap day in 0099`, () => {
    expect(queryBound(bound, '0099-02-29')).toMatchObject({ code: 'invalid_params' });
  });
}
