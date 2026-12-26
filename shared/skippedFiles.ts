/** A file that was chosen but cannot be used, and why. */
export interface SkippedFile {
  name: string;
  reason: string;
}

export function describeSkipped(skipped: SkippedFile[]): string | undefined {
  if (skipped.length === 0) return undefined;
  const more = skipped.length > 1 ? `（另有 ${skipped.length - 1} 个文件也无法使用）` : '';
  return `${skipped[0].name}：${skipped[0].reason}${more}`;
}
