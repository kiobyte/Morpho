/** Thrown when a file cannot be read without its password. */
export class LockedFileError extends Error {
  readonly statusCode = 422;
  constructor(fileName?: string) {
    super(`${fileName ? `「${fileName}」` : '这个文件'}设了密码。请到“转换”页打开它，输入密码后再转`);
    this.name = 'LockedFileError';
  }
}
