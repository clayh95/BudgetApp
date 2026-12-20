import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AmazonBridgeService } from './amazon-bridge.service';
let auth: any, bridge: AmazonBridgeService, messages: any[];
let reply: (message: any) => any;
beforeEach(() => {
  auth = { currentUser: { uid: 'signed-in-user' } };
  bridge = new AmazonBridgeService(auth);
  bridge.extensionId = 'a'.repeat(32);
  messages = [];
  reply = (message) => ({
    ok: true,
    requestId: message.requestId,
    ...(message.type === 'poll' ? { result: { status: 'complete', payments: [] } } : {}),
  });
  Object.defineProperty(window, 'chrome', {
    configurable: true,
    value: {
      runtime: {
        sendMessage: (_id: string, message: any, callback: any) => {
          messages.push(message);
          callback(reply(message));
        },
      },
    },
  });
});
afterEach(() => {
  delete (window as any).chrome;
  localStorage.removeItem('budgetapp.amazonExtensionId');
});
it('uses one request nonce for start, result polling and acknowledgment after import', async () => {
  const result = await bridge.sync(30, new AbortController().signal, vi.fn());
  expect(messages.map((m) => m.type)).toEqual(['start', 'poll']);
  expect(new Set(messages.map((m) => m.requestId)).size).toBe(1);
  expect(messages[0].days).toBe(30);
  expect(result.data).toEqual({ status: 'complete', payments: [] });
  await result.acknowledge();
  expect(messages.map((m) => m.type)).toEqual(['start', 'poll', 'ack']);
  expect(new Set(messages.map((m) => m.requestId)).size).toBe(1);
});
it('does not return purchase data if authentication changes while waiting for a response', async () => {
  reply = (message) => {
    if (message.type === 'poll') auth.currentUser = null;
    return { ok: true, requestId: message.requestId, result: message.type === 'poll' ? {} : undefined };
  };
  await expect(bridge.sync(30, new AbortController().signal, vi.fn())).rejects.toThrow('sign-in changed');
  expect(messages.map((m) => m.type)).toEqual(['start', 'poll']);
});
it('rejects responses bound to another request and supports saved import when Chrome is unavailable', async () => {
  reply = () => ({ ok: true, requestId: 'wrong-request' });
  await expect(bridge.connect()).rejects.toThrow('unavailable');
  delete (window as any).chrome;
  await expect(bridge.connect()).rejects.toThrow('import a saved collection');
});
it('only replaces the saved extension when the candidate answers the connection probe', async () => {
  const candidate = 'b'.repeat(32);
  reply = () => ({ ok: false });
  await expect(bridge.connect(candidate)).rejects.toThrow();
  expect(bridge.extensionId).toBe('a'.repeat(32));
  reply = () => ({ ok: true });
  await bridge.connect(candidate);
  expect(bridge.extensionId).toBe(candidate);
});
