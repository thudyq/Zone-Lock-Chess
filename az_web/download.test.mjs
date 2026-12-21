import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { downloadAsset } from "./download.mjs";

test("download reports decoded progress regardless of compressed Content-Length", async () => {
    const progress = [];
    const response = new Response(new ReadableStream({ start(controller) {
        controller.enqueue(Uint8Array.of(1, 2));
        controller.enqueue(Uint8Array.of(3));
        controller.close();
    } }), { headers: { "Content-Length": "1", "Content-Encoding": "gzip" } });
    const bytes = await downloadAsset("test", 3, (...p) => progress.push(p), async () => response);
    assert.deepEqual([...bytes], [1, 2, 3]);
    assert.deepEqual(progress, [[0, 3], [2, 3], [3, 3]]);
});

test("download rejects HTTP errors and incomplete or oversized bodies", async () => {
    for (const [response, error] of [
        [new Response(null, { status: 503 }), /HTTP 503/],
        [new Response(Uint8Array.of(1)), /下载不完整/],
        [new Response(Uint8Array.of(1, 2, 3)), /大小不匹配/]
    ]) await assert.rejects(downloadAsset("test", 2, () => {}, async () => response), error);
});

test("Worker downloads the versioned runtime once and initializes each of the four models", async () => {
    const originalFetch = globalThis.fetch;
    const messages = [];
    const requests = [];
    globalThis.self = { postMessage: message => messages.push(message) };
    globalThis.fetch = async url => {
        const file = new URL(url);
        requests.push(file);
        return new Response(await readFile(file));
    };
    try {
        await import("./worker.mjs");
        for (const size of [7, 9, 11, 13]) {
            messages.length = 0;
            await self.onmessage({ data: { type: "prepare", requestId: size, gameId: "test", boardSize: size } });
            assert.equal(messages.at(-1).type, "ready", JSON.stringify(messages.at(-1)));
            assert.ok(messages.some(m => m.phase === "model" && m.received === m.total));
            assert.ok(messages.some(m => m.phase === "initialize"));
            assert.ok(messages.every(m => m.requestId === size && m.gameId === "test"));
        }
        assert.equal(requests.filter(url => url.pathname.endsWith(".wasm")).length, 1);
        assert.equal(requests.find(url => url.pathname.endsWith(".wasm")).search, "?v=1.23.2");
        const models = requests.filter(url => url.pathname.endsWith(".onnx"));
        assert.equal(models.length, 4);
        assert.ok(models.every(url => /^\?v=[a-f0-9]{64}$/.test(url.search)));
    } finally {
        globalThis.fetch = originalFetch;
        delete globalThis.self;
    }
});
