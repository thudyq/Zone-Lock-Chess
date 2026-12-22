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

// Only GitHub Pages uses the mirror. Wait for failure before requesting the origin.
export async function downloadVerifiedAsset({ url, cdnUrl, bytes, sha256 }, report, fetcher = fetch) {
    if (url.hostname.endsWith(".github.io") && cdnUrl && globalThis.crypto?.subtle) {
        try {
            const data = await downloadAsset(cdnUrl, bytes, report, fetcher);
            const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
            const hex = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
            if (hex === sha256) return data;
        } catch {
            // Network, CORS, stream or digest failure. Keep the original cache key below.
        }
    }
    return downloadAsset(url, bytes, report, fetcher);
}
