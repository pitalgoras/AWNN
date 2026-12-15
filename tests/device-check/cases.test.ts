import { describe, it } from 'vitest';
import { CASES } from './cases';

describe('device check', () => {
  for (const c of CASES) it(c.name, c.run, 20000);
});
