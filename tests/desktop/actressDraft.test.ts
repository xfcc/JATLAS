import { countPendingActressFields } from '../../apps/desktop/renderer/src/actressDraft';

const empty = { name: '', tierId: 3, video_count: 0 };

describe('actor detail pending changes', () => {
  it('starts clean and ignores whitespace that is removed on save', () => {
    expect(countPendingActressFields(empty, empty)).toBe(0);
    const saved = { ...empty, name: 'Example', aliases: ['A', 'B'], roman: 'Original' };
    expect(countPendingActressFields(saved, { ...saved, name: ' Example ', roman: 'Original ' })).toBe(0);
  });

  it('counts changed fields once and counts cleared values as changes', () => {
    const saved = { ...empty, name: 'Example', birthday: '1990', aliases: ['Old'], tags: ['One', 'Two'] };
    const draft = { ...saved, birthday: '', aliases: ['New', 'Alt'], tags: [], tierId: 5 };
    expect(countPendingActressFields(saved, draft)).toBe(4);
    expect(countPendingActressFields(draft, draft)).toBe(0);
  });
});
