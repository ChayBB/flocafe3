/** SMS providers. Only the in-process mock exists; it records messages and never touches the network. */

export interface SmsSendResult {
  ok: boolean;
  messageId?: string;
  error?: string;
}

export interface SmsProvider {
  readonly id: string;
  send(toE164: string, body: string): Promise<SmsSendResult>;
}

export interface MockSmsMessage {
  to: string;
  body: string;
  messageId: string;
  at: string;
}

const MOCK_OUTBOX_LIMIT = 500;
const mockOutbox: MockSmsMessage[] = [];
let mockCounter = 0;

export const mockSmsProvider: SmsProvider = {
  id: 'mock',
  async send(toE164, body) {
    mockCounter += 1;
    const messageId = `mock-${Date.now()}-${mockCounter}`;
    mockOutbox.push({ to: toE164, body, messageId, at: new Date().toISOString() });
    if (mockOutbox.length > MOCK_OUTBOX_LIMIT)
      mockOutbox.splice(0, mockOutbox.length - MOCK_OUTBOX_LIMIT);
    return { ok: true, messageId };
  },
};

export function mockSmsOutbox(): readonly MockSmsMessage[] {
  return mockOutbox;
}

export function clearMockSmsOutbox(): void {
  mockOutbox.length = 0;
}
