import { describe, expect, it, vi } from 'vitest';
import { handleWebhookRequest } from '../src/http/webhook';
import { isBearerAuthorized } from '../src/http/auth';

const SECRET = 'webhook-secret';
const req = (body: unknown, token?: string, method = 'POST') =>
  new Request('https://x.vercel.app/api/webhook', {
    method,
    headers: token ? { 'x-telegram-bot-api-secret-token': token, 'content-type': 'application/json' } : {},
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });

describe('handleWebhookRequest', () => {
  it('rejects missing or wrong secret tokens without processing', async () => {
    const handleUpdate = vi.fn();
    expect((await handleWebhookRequest(req({ update_id: 1 }), { secret: SECRET, handleUpdate })).status).toBe(401);
    expect((await handleWebhookRequest(req({ update_id: 1 }, 'nope'), { secret: SECRET, handleUpdate })).status).toBe(401);
    expect((await handleWebhookRequest(req({ update_id: 1 }, SECRET), { secret: undefined, handleUpdate })).status).toBe(401);
    expect(handleUpdate).not.toHaveBeenCalled();
  });

  it('processes valid updates and answers 200', async () => {
    const handleUpdate = vi.fn().mockResolvedValue(undefined);
    const res = await handleWebhookRequest(req({ update_id: 7 }, SECRET), { secret: SECRET, handleUpdate });
    expect(res.status).toBe(200);
    expect(handleUpdate).toHaveBeenCalledWith({ update_id: 7 });
  });

  it('still answers 200 when the handler throws, so Telegram does not retry', async () => {
    const handleUpdate = vi.fn().mockRejectedValue(new Error('db down'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await handleWebhookRequest(req({ update_id: 8 }, SECRET), { secret: SECRET, handleUpdate });
    expect(res.status).toBe(200);
    spy.mockRestore();
  });

  it('answers within the soft timeout and hands slow work to waitUntil', async () => {
    let finish!: () => void;
    const handleUpdate = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const waitUntil = vi.fn();
    const res = await handleWebhookRequest(req({ update_id: 9 }, SECRET), {
      secret: SECRET,
      handleUpdate,
      waitUntil,
      softTimeoutMs: 20,
    });
    expect(res.status).toBe(200);
    expect(waitUntil).toHaveBeenCalledTimes(1);
    finish();
  });

  it('rejects non-POST and malformed bodies', async () => {
    const handleUpdate = vi.fn();
    expect((await handleWebhookRequest(req(null, SECRET, 'GET'), { secret: SECRET, handleUpdate })).status).toBe(405);
    expect((await handleWebhookRequest(req({ hello: 1 }, SECRET), { secret: SECRET, handleUpdate })).status).toBe(400);
  });
});

describe('isBearerAuthorized', () => {
  it('accepts only the exact bearer secret', () => {
    expect(isBearerAuthorized('Bearer s3cret', 's3cret')).toBe(true);
    expect(isBearerAuthorized('bearer s3cret', 's3cret')).toBe(true);
    expect(isBearerAuthorized('Bearer s3cre', 's3cret')).toBe(false);
    expect(isBearerAuthorized('s3cret', 's3cret')).toBe(false);
    expect(isBearerAuthorized(null, 's3cret')).toBe(false);
    expect(isBearerAuthorized('Bearer x', undefined)).toBe(false);
  });
});
