// Fetch decoded bytes so progress is independent of HTTP compression.
export async function downloadAsset(url, total, report, fetcher = fetch) {
    report(0, total);
    const response = await fetcher(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (!response.body) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length !== total) throw new Error("资源大小不匹配");
        report(total, total);
        return bytes;
    }
    const bytes = new Uint8Array(total);
    const reader = response.body.getReader();
    let received = 0;
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (received + value.length > total) throw new Error("资源大小不匹配");
            bytes.set(value, received);
            received += value.length;
            report(received, total);
        }
        if (received !== total) throw new Error("资源下载不完整");
        return bytes;
    } catch (error) {
        await reader.cancel().catch(() => {});
        throw error;
    } finally {
        reader.releaseLock();
    }
}
