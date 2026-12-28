import { describe, expect, it } from 'vitest';
import { mayHaveSession } from './storedSession';

const store = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, 'x'])) as unknown as Storage;

describe('mayHaveSession', () => {
  it('is true for a stored session and for a confirmation link', () => {
    expect(mayHaveSession(store(['theme', 'sb-abc-auth-token']), '')).toBe(true);
    expect(mayHaveSession(store([]), '#access_token=a&refresh_token=b')).toBe(true);
  });
  it('is false for an ordinary visitor', () => {
    expect(mayHaveSession(store(['theme', 'cortiq_consent', 'sb-abc-auth-token-code-verifier']), '#pricing')).toBe(false);
    expect(mayHaveSession(undefined, '')).toBe(false);
  });
});
