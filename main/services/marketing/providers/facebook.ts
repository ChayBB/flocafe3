/**
 * Facebook Page publishers. Only the in-process mock exists: it records posts and never touches the
 * network. A Graph API publisher needs owner approval and an owner-supplied Page token first.
 */

export interface SocialPublishResult {
  ok: boolean;
  externalId?: string;
  error?: string;
}

export interface SocialProvider {
  readonly id: string;
  publish(post: { message: string; link: string | null }): Promise<SocialPublishResult>;
}

export interface MockSocialPost {
  message: string;
  link: string | null;
  externalId: string;
  at: string;
}

const MOCK_OUTBOX_LIMIT = 200;
const mockOutbox: MockSocialPost[] = [];
let mockCounter = 0;
let nextFailure: string | null = null;

export const mockFacebookProvider: SocialProvider = {
  id: 'mock',
  async publish({ message, link }) {
    if (nextFailure) {
      const error = nextFailure;
      nextFailure = null;
      return { ok: false, error };
    }
    mockCounter += 1;
    const externalId = `mock-post-${Date.now()}-${mockCounter}`;
    mockOutbox.push({ message, link, externalId, at: new Date().toISOString() });
    if (mockOutbox.length > MOCK_OUTBOX_LIMIT)
      mockOutbox.splice(0, mockOutbox.length - MOCK_OUTBOX_LIMIT);
    return { ok: true, externalId };
  },
};

export function mockFacebookOutbox(): readonly MockSocialPost[] {
  return mockOutbox;
}

export function clearMockFacebookOutbox(): void {
  mockOutbox.length = 0;
  nextFailure = null;
}

/** Makes the next mock publish fail with `error`, so retry paths can be exercised. */
export function failNextMockFacebookPublish(error: string): void {
  nextFailure = error;
}
