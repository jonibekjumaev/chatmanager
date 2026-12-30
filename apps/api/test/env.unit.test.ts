import { describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env';

const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  TELEGRAM_WEBHOOK_SECRET: 'secret-12345',
  JWT_SECRET: 'x'.repeat(32),
};

describe('env validation', () => {
  it('allows TELEGRAM_DEV_PLAIN_CONNECTION outside production', () => {
    const env = loadEnv({ ...base, TELEGRAM_DEV_PLAIN_CONNECTION: 'demo-conn-1' });
    expect(env.TELEGRAM_DEV_PLAIN_CONNECTION).toBe('demo-conn-1');
    expect(loadEnv({ ...base, NODE_ENV: 'development', TELEGRAM_DEV_PLAIN_CONNECTION: 'c' })).toBeTruthy();
  });

  it('refuses TELEGRAM_DEV_PLAIN_CONNECTION in production', () => {
    expect(() => loadEnv({ ...base, NODE_ENV: 'production', TELEGRAM_DEV_PLAIN_CONNECTION: 'demo-conn-1' })).toThrow(
      /TELEGRAM_DEV_PLAIN_CONNECTION/,
    );
  });

  it('boots in production without the dev setting', () => {
    expect(loadEnv({ ...base, NODE_ENV: 'production' }).NODE_ENV).toBe('production');
  });
});
