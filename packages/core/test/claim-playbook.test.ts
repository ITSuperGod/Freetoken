import { describe, expect, it } from 'vitest';
import { resolveClaimSteps } from '../src';

describe('resolveClaimSteps', () => {
  it('keeps structured steps unchanged', () => {
    const steps = [{ action: 'click' as const, selector: '#claim' }];
    expect(resolveClaimSteps({ steps, guide: ['说明'] })).toEqual(steps);
  });

  it('turns guide lines into human steps when steps are empty', () => {
    expect(resolveClaimSteps({ steps: [], guide: [' 注册并登录 ', '', '进入控制台领取额度'] })).toEqual([
      { action: 'human', value: '注册并登录' },
      { action: 'human', value: '进入控制台领取额度' },
    ]);
  });

  it('returns empty for null or empty playbook', () => {
    expect(resolveClaimSteps(null)).toEqual([]);
    expect(resolveClaimSteps({ steps: [], guide: [] })).toEqual([]);
  });
});
