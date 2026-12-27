/** Why something failed, as it can be shown. When the engine does not answer, a browser says only "Failed to fetch". */
export function reasonOf(err: unknown, otherwise: string): string {
  if (!(err instanceof Error) || !err.message) return otherwise;
  const unanswered = err instanceof SyntaxError || (err instanceof TypeError && /fetch|network|load failed/i.test(err.message));
  return unanswered ? '转换引擎没有响应，等几秒再试；还是不行就重新打开 Mutabo' : err.message;
}
