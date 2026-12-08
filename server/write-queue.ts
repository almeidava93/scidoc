export function createWriteQueue() {
  let pending = Promise.resolve();
  return function enqueue<T>(write: () => Promise<T>): Promise<T> {
    const result = pending.then(write);
    pending = result.then(() => {}, () => {});
    return result;
  };
}
