// Release smoke tests must use mocks or an isolated loopback server.
import { Socket } from 'node:net';

const localHosts = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);
const originalConnect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const normalized = Array.isArray(args[0]) ? args[0] : args;
  const options = normalized[0];
  const host = typeof options === 'object' && options !== null
    ? options.host
    : typeof normalized[1] === 'string' ? normalized[1] : 'localhost';
  if ((typeof options === 'object' && options?.path) || !localHosts.has(host ?? 'localhost')) {
    throw new Error('Release smoke tests cannot connect to external services');
  }
  return Reflect.apply(originalConnect, this, args);
};
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (!localHosts.has(url.hostname)) {
    throw new Error('Release smoke tests require a mock for external fetch');
  }
  return originalFetch(input, init);
};
