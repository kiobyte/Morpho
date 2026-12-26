/**
 * Whether a program is there is found out by starting it, which can take seconds. Everybody who asks meanwhile shares
 * one look, and what has been found so far can be read without waiting.
 */
export class Detection<T> {
  /** What the last look found. Undefined before the first one ends, and after something was installed. */
  known: T | undefined;
  private look: Promise<T> | undefined;

  /** `lasts` says which findings hold until the next reset; after any other, the next question looks again. */
  constructor(
    private readonly find: () => Promise<T>,
    private readonly missing: T,
    private readonly lasts: (found: T) => boolean
  ) {}

  /** There is no finding yet, or one that is being checked again. */
  get open(): boolean {
    return this.known === undefined || (this.look !== undefined && !this.lasts(this.known));
  }

  get(again = false): Promise<T> {
    if (!again && this.known !== undefined && this.lasts(this.known)) return Promise.resolve(this.known);
    if (this.look) return this.look;
    const look: Promise<T> = this.find()
      .catch(() => this.missing)
      .then((found) => {
        // Something was installed meanwhile: only a look that began after that counts
        if (this.look !== look) return this.get();
        this.look = undefined;
        this.known = found;
        return found;
      });
    this.look = look;
    return look;
  }

  reset(): void {
    this.known = undefined;
    this.look = undefined;
  }
}
