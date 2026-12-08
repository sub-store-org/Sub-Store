/**
 * 以有限的并发数依次处理 items, 返回结果顺序与 items 一致.
 * mapper 抛出的错误会被原样抛出; 如需隔离单项失败, 请在 mapper 内部 catch.
 */
export async function mapWithConcurrency(items, limit, mapper) {
    const list = Array.from(items);
    const results = new Array(list.length);
    const workerCount = Math.max(1, Math.min(limit || 1, list.length));
    let nextIndex = 0;

    const workers = Array.from({ length: workerCount }, async () => {
        while (nextIndex < list.length) {
            const index = nextIndex;
            nextIndex += 1;
            results[index] = await mapper(list[index], index);
        }
    });

    await Promise.all(workers);
    return results;
}

/**
 * 给 promise 加超时. ms 不是正数时直接返回原 promise.
 */
export function withTimeout(promise, ms, message = `Timeout after ${ms}ms`) {
    if (!(ms > 0)) return promise;
    let timer;
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(message)), ms);
        }),
    ]).finally(() => clearTimeout(timer));
}
