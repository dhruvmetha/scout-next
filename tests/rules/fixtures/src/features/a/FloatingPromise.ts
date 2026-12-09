export function run(work: () => Promise<void>) {
  work();
}
