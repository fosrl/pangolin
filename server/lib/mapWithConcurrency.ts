/**
 * Like `Promise.all(items.map(fn))`, but runs at most `concurrency` calls at
 * once and preserves input order in the results.
 *
 * If any call throws, the remaining workers stop picking up new items and the
 * returned promise rejects with the first error. Calls already in flight are
 * left to finish, but their results are discarded.
 */
export async function mapWithConcurrency<T, R>(
    items: T[],
    concurrency: number,
    fn: (item: T) => Promise<R>
): Promise<R[]> {
    const results = new Array<R>(items.length);
    let nextIndex = 0;
    let failed = false;

    const worker = async () => {
        // the workers will pick all items by the end of the loop
        // as once one worker has incremented `nextIndex`, the next worker
        // will not fetch the result for the same item.
        while (!failed && nextIndex < items.length) {
            const index = nextIndex++;
            try {
                results[index] = await fn(items[index]);
            } catch (error) {
                failed = true;
                throw error;
            }
        }
    };

    // the work is separated into `n` workers which run async operations at once
    await Promise.all(
        Array.from(
            { length: Math.max(1, Math.min(concurrency, items.length)) },
            worker
        )
    );
    return results;
}
