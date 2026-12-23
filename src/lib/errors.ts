/**
 * A message fit for a toast. Native module failures arrive as "Call to function
 * 'ExpoSharing.shareAsync' has been rejected. → Caused by: …"; people get the cause (when it
 * reads like a sentence) or the fallback, never the function name.
 */
export function userMessage(e: unknown, fallback: string): string {
  const raw = String((e as Error)?.message ?? e ?? '').trim();
  if (!raw) return fallback;
  const internal =
    /(Call to function|Calling the) '[\w.]+'|has been rejected|function has failed|Exception\b|\bat [\w.$]+ \(/i;
  if (!internal.test(raw)) return raw.replace(/^Error:\s*/, '');
  const cause = /Caused by:\s*([^\n→]+)/.exec(raw)?.[1]?.trim();
  if (cause && !internal.test(cause) && /^[A-Z][^{}<>]{8,160}$/.test(cause))
    return cause.replace(/\.$/, '');
  return fallback;
}
