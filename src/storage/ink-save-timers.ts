/** Debounce writes after a change, and keep CPU-heavy preparation out of an active stroke.
 * A cancelled stroke may not mark the document dirty again, so retry postponed work. */
export class InkSaveTimers {
  private generation = 0;
  private journal: number | undefined;
  private save: number | undefined;

  constructor(
    private readonly writing: () => boolean,
    private readonly writeJournal: (idle: () => boolean) => Promise<void>,
    private readonly saveNote: (idle: () => boolean) => Promise<void>,
  ) {}

  schedule(): void {
    this.cancel();
    const generation = this.generation;
    const arm = (key: 'journal' | 'save', delay: number, task: (idle: () => boolean) => Promise<void>) => {
      const idle = () => this.generation === generation && !this.writing();
      this[key] = window.setTimeout(async () => {
        if (idle()) await task(idle);
        if (generation === this.generation && this.writing()) arm(key, delay, task);
      }, delay);
    };
    arm('journal', 400, this.writeJournal);
    arm('save', 1200, this.saveNote);
  }

  cancel(): void {
    this.generation++;
    window.clearTimeout(this.journal);
    window.clearTimeout(this.save);
    this.journal = this.save = undefined;
  }
}
