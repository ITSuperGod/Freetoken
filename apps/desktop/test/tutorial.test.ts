import { describe, expect, it } from 'vitest';
import {
  TUTORIAL_STEPS,
  TUTORIAL_STORAGE_KEY,
  computeTooltipPosition,
  hasSeenTutorial,
  markTutorialSeen,
  type TutorialSpotlightStep,
  type TutorialStorage,
} from '../src/renderer/src/lib/tutorial';

function memoryStorage(initial: Record<string, string> = {}): TutorialStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? (data[key] ?? null) : null),
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

describe('tutorial state', () => {
  it('treats first run as unseen and remembers completion', () => {
    const storage = memoryStorage();
    expect(hasSeenTutorial(storage)).toBe(false);
    markTutorialSeen(storage);
    expect(storage.data[TUTORIAL_STORAGE_KEY]).toBe('done');
    expect(hasSeenTutorial(storage)).toBe(true);
  });

  it('is safe when storage is unavailable or throws', () => {
    expect(hasSeenTutorial(null)).toBe(false);
    expect(() => markTutorialSeen(null)).not.toThrow();
    const broken: TutorialStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(hasSeenTutorial(broken)).toBe(false);
    expect(() => markTutorialSeen(broken)).not.toThrow();
  });
});

describe('tutorial steps', () => {
  it('starts with welcome and ends with finish, with unique ids', () => {
    expect(TUTORIAL_STEPS.length).toBeGreaterThanOrEqual(6);
    expect(TUTORIAL_STEPS[0]?.kind).toBe('intro');
    expect(TUTORIAL_STEPS[TUTORIAL_STEPS.length - 1]?.kind).toBe('finish');
    const ids = TUTORIAL_STEPS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('covers all main pages with spotlight targets and actionable copy', () => {
    const targets = TUTORIAL_STEPS.filter((s): s is TutorialSpotlightStep => s.kind === 'spotlight');
    expect(targets.map((s) => s.target)).toEqual([
      'stats-overview',
      'intel-top',
      'claim-guide',
      'providers-top',
      'routing-top',
      'clients-top',
      'settings-top',
      'tutorial-button',
    ]);
    for (const step of targets) {
      expect(step.bullets.length).toBeGreaterThan(0);
      expect(step.title.trim().length).toBeGreaterThan(0);
    }
  });
});

describe('computeTooltipPosition', () => {
  const viewport = { width: 1440, height: 920 };
  const tooltip = { width: 340, height: 320 };

  it('prefers the requested placement when there is room', () => {
    const target = { top: 100, left: 400, width: 400, height: 50 };
    const bottom = computeTooltipPosition(target, tooltip, viewport, 'bottom');
    expect(bottom.left).toBe(430);
    expect(bottom.top).toBe(164);

    const top = computeTooltipPosition({ top: 500, left: 400, width: 400, height: 50 }, tooltip, viewport, 'top');
    expect(top.top).toBe(500 - 14 - 320);
  });

  it('flips to another side when preferred side overflows', () => {
    const nearBottom = { top: 800, left: 400, width: 400, height: 60 };
    const flipped = computeTooltipPosition(nearBottom, tooltip, viewport, 'bottom');
    // 底部放不下时翻转到上方
    expect(flipped.top).toBe(800 - 14 - 320);
    expect(flipped.left).toBe(430);

    const nearLeft = { top: 300, left: 20, width: 50, height: 40 };
    const right = computeTooltipPosition(nearLeft, tooltip, viewport, 'left');
    expect(right.left).toBe(20 + 50 + 14);
  });

  it('always clamps inside the viewport margins', () => {
    const huge = { width: 2000, height: 2000 };
    const pos = computeTooltipPosition({ top: 10, left: 10, width: 20, height: 20 }, huge, viewport, 'top');
    expect(pos.left).toBe(16);
    expect(pos.top).toBe(16);

    const edge = computeTooltipPosition({ top: 900, left: 1430, width: 10, height: 10 }, tooltip, viewport, 'right');
    expect(edge.left).toBeLessThanOrEqual(viewport.width - tooltip.width - 16);
    expect(edge.top).toBeLessThanOrEqual(viewport.height - tooltip.height - 16);
  });
});
