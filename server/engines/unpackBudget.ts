import { Transform } from 'node:stream';

/** Also what a ZIP without the ZIP64 extension can hold, which is what JSZip writes. */
const MAX_UNPACKED_BYTES = 4 * 1024 ** 3 - 1;
const MAX_ENTRIES = 200_000;
/** Real files rarely shrink below 1/200; small archives may, so the ratio only counts from this size on. */
const MAX_RATIO = 200;
const RATIO_COUNTS_FROM = 256 * 1024 * 1024;

const sizeText = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${Math.round(bytes / 1024 / 1024)} MB`;

/** Stops archives that would fill the disk or the memory, whether by accident or on purpose. */
export class UnpackBudget {
  private bytes = 0;
  private entries = 0;

  constructor(private readonly packedSize: number) {}

  add(bytes: number, entries = 0): void {
    this.bytes += bytes;
    this.entries += entries;
    if (this.entries > MAX_ENTRIES) {
      throw new Error(`压缩包内的文件超过 ${MAX_ENTRIES} 个，已停止解压`);
    }
    if (this.bytes > MAX_UNPACKED_BYTES) {
      throw new Error(`压缩包解压后超过 ${sizeText(MAX_UNPACKED_BYTES + 1)}，已停止解压`);
    }
    if (this.bytes > RATIO_COUNTS_FROM && this.bytes > this.packedSize * MAX_RATIO) {
      throw new Error(
        `压缩包只有 ${sizeText(this.packedSize)}，解压后却超过 ${sizeText(this.bytes)}，疑似压缩炸弹，已停止解压`
      );
    }
  }

  /** Counts what really comes out; the sizes an archive declares can be wrong. */
  meter(): Transform {
    return new Transform({
      transform: (chunk: Buffer, _encoding, callback) => {
        try {
          this.add(chunk.length);
          callback(null, chunk);
        } catch (err) {
          callback(err as Error);
        }
      },
    });
  }
}
