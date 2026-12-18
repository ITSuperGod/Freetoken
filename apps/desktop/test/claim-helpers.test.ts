import { describe, expect, it } from 'vitest';
import type { ClaimPlaybook } from '@freetoken/core';
import { isGuideOnlyPlaybook, looksLikeAutoCapturedKey } from '../src/main/claim-helpers';

function makePlaybook(patch: Partial<ClaimPlaybook>): ClaimPlaybook {
  return {
    platform: 'DeepSeek',
    kind: 'manual',
    steps: [],
    guide: [],
    adapter_version: '1.0.0',
    last_tested_at: null,
    success_rate: null,
    ...patch,
  };
}

describe('claim helpers', () => {
  it('detects guide-only playbooks without structured steps', () => {
    expect(isGuideOnlyPlaybook(makePlaybook({ guide: ['登录控制台', '创建 API Key'] }))).toBe(true);
    expect(isGuideOnlyPlaybook(makePlaybook({ guide: ['   '] }))).toBe(false);
    expect(
      isGuideOnlyPlaybook(
        makePlaybook({
          steps: [{ action: 'click', selector: '#login' }],
          guide: ['登录控制台'],
        }),
      ),
    ).toBe(false);
    expect(isGuideOnlyPlaybook(null)).toBe(false);
  });

  it('accepts credential-shaped keys shown on platform pages', () => {
    expect(looksLikeAutoCapturedKey('sk-1234567890abcdef1234567890abcdef')).toBe(true);
    expect(looksLikeAutoCapturedKey('sk-or-v1-abcdef1234567890abcdef1234567890')).toBe(true);
    expect(looksLikeAutoCapturedKey('gsk_abcdefghijklmnopqrstuvwx')).toBe(true);
    expect(looksLikeAutoCapturedKey('AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6')).toBe(true);
  });

  it('rejects placeholders, masks, URLs and ordinary text', () => {
    expect(looksLikeAutoCapturedKey('sk-xxxxxxxxxxxxxxxxxxxxxxxxxxxx')).toBe(false);
    expect(looksLikeAutoCapturedKey('sk-xxxxxxxxxxxxxxxx')).toBe(false);
    expect(looksLikeAutoCapturedKey('sk-0000000000000000')).toBe(false);
    expect(looksLikeAutoCapturedKey('sk-1234********6789')).toBe(false);
    expect(looksLikeAutoCapturedKey('https://api.example.com/v1/chat/completions')).toBe(false);
    expect(looksLikeAutoCapturedKey('please paste your api key here')).toBe(false);
    expect(looksLikeAutoCapturedKey('example-api-key-1234567890')).toBe(false);
    expect(looksLikeAutoCapturedKey('short-key')).toBe(false);
  });
});
