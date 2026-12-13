import { describe, it, expect } from 'vitest';
import { clientIdsFromConfig, nextClientId } from '../spotify-auth';

describe('clientIdsFromConfig', () => {
  it('prefers the list', () => {
    expect(clientIdsFromConfig({ spotifyClientId: 'a', spotifyClientIds: ['a', 'b'] })).toEqual(['a', 'b']);
  });

  it('falls back to the single id (older backend)', () => {
    expect(clientIdsFromConfig({ spotifyClientId: 'a' })).toEqual(['a']);
    expect(clientIdsFromConfig({ spotifyClientId: null })).toEqual([]);
  });
});

describe('nextClientId', () => {
  const ids = ['a', 'b', 'c'];

  it('starts with the first app', () => {
    expect(nextClientId(ids)).toBe('a');
  });

  it('starts with the remembered app', () => {
    expect(nextClientId(ids, [], 'c')).toBe('c');
  });

  it('ignores a remembered app that is no longer configured', () => {
    expect(nextClientId(ids, [], 'x')).toBe('a');
  });

  it('skips apps already tried, in order', () => {
    expect(nextClientId(ids, ['a'])).toBe('b');
    expect(nextClientId(ids, ['c'], 'c')).toBe('a');
    expect(nextClientId(ids, ['a', 'b'])).toBe('c');
  });

  it('is null once every app was tried', () => {
    expect(nextClientId(ids, ['a', 'b', 'c'])).toBeNull();
    expect(nextClientId([], [])).toBeNull();
  });
});
