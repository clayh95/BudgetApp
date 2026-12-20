export const BRIDGE_PROTOCOL = 'budgetapp-amazon-v1';
const origins = new Set([
  'http://localhost:4200',
  'http://127.0.0.1:4200',
  'https://budgetapp-fcb30.web.app',
  'https://budgetapp-fcb30.firebaseapp.com',
]);
export function allowedSender(sender) {
  if (sender?.id || !Number.isInteger(sender?.tab?.id)) return false;
  try {
    const url = new URL(sender.url);
    return origins.has(url.origin) && url.pathname === '/amazon' && (!sender.origin || sender.origin === url.origin);
  } catch {
    return false;
  }
}
export function validRequest(message) {
  return (
    message?.protocol === BRIDGE_PROTOCOL &&
    typeof message.requestId === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(message.requestId) &&
    ['probe', 'start', 'poll', 'ack'].includes(message.type)
  );
}
export function ownsRequest(record, sender, now = Date.now()) {
  return (
    !!record &&
    allowedSender(sender) &&
    record.tabId === sender.tab.id &&
    record.origin === new URL(sender.url).origin &&
    record.expiresAt > now
  );
}
