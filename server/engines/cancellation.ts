export class ConversionCancelledError extends Error {
  constructor(message = '转换任务已由用户取消') {
    super(message);
    this.name = 'ConversionCancelledError';
  }
}
