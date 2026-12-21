/** Counts how many times each step function ran. */
export class Counter {
  private readonly counts = new Map<string, number>();

  add(name: string): void {
    this.counts.set(name, this.get(name) + 1);
  }

  get(name: string): number {
    return this.counts.get(name) ?? 0;
  }
}
