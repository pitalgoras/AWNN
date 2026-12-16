import { describe, it } from 'vitest';
import { CASES, SLOW_CASES } from '../src/cases';

describe('audio latency', () => {
  for (const c of [...CASES, ...SLOW_CASES]) it(c.name, c.run, 60000);
});
