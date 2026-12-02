// Small, pure helpers for bug-report screenshots (kept apart so they can be tested).

/**
 * Its own name for every screenshot. Two from one report upload at the same moment, so a
 * time alone gave them the same name and the second was refused ("already exists").
 */
export function screenshotKey(uid: string, index: number, png: boolean, now = Date.now()): string {
  const tail = Math.random().toString(36).slice(2, 8);
  return `${uid}/${now}-${index}-${tail}.${png ? 'png' : 'jpg'}`;
}

/** A slow or busy storage server (timeout, 5xx) is worth one more try; a refusal isn't. */
export function worthRetrying(error: { status?: number | string; statusCode?: number | string; message?: string }): boolean {
  const code = Number(error.status ?? error.statusCode);
  if (code >= 500 || code === 408 || code === 429) return true;
  return /timeout|timed out|network request failed/i.test(error.message ?? '');
}
