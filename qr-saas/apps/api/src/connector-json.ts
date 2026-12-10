type JsonBody = { kind: 'json'; value: unknown } | { kind: 'invalid' } | { kind: 'too_large' };

/** Reads only up to the endpoint's byte limit, including when no Content-Length is provided. */
export async function readConnectorJson(request: Request, limit: number): Promise<JsonBody> {
  if (Number(request.headers.get('content-length')) > limit) return { kind: 'too_large' };
  if (!request.body) return { kind: 'invalid' };
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        void reader.cancel().catch(() => {});
        return { kind: 'too_large' };
      }
      text += decoder.decode(value, { stream: true });
    }
    return { kind: 'json', value: JSON.parse(text + decoder.decode()) };
  } catch {
    void reader.cancel().catch(() => {});
    return { kind: 'invalid' };
  } finally {
    reader.releaseLock();
  }
}
