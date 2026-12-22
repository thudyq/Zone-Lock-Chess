const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("./server");
const { isLegalMove } = require("./rules");

async function setup(t, options = {}) {
    let now = 0;
    const { server, cleanup } = createServer({ origin: "", clock: () => now, ...options });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => {
        server.close();
        server.closeAllConnections();
    });
    const base = "http://127.0.0.1:" + server.address().port;
    async function request(path, body, player, status = 200, headers = {}) {
        const response = await fetch(base + path, {
            method: body === undefined ? "GET" : "POST",
            headers: {
                "Content-Type": "application/json",
                ...(player && { Authorization: "Bearer " + player.playerToken }),
                ...headers
            },
            body: typeof body === "string" ? body : JSON.stringify(body)
        });
        const result = await response.json();
        assert.equal(response.status, status, path + " " + (result.error || ""));
        return result;
    }
    return { base, request, advance(minutes) { now += minutes * 60000; cleanup(); } };
}

async function game(t, boardSize = 7) {
    const { request, advance } = await setup(t);
    const { code } = await request("/create-room", { boardSize });
    const a = await request("/join-room", { code });
    const b = await request("/join-room", { code });
    const post = (route, p, data = {}, status) =>
        request(route, { code, playerId: p.playerId, ...data }, p, status);
    const state = (p, status) => request("/room-state?room=" + code, undefined, p, status);
    await post("/choose-color", a, { color: 1 });
    await post("/choose-color", b, { color: 2 });
    return { a, b, post, state, advance };
}

test("only public state is shared and writes require matching membership", async t => {
    const { a, b, post, state } = await game(t);
    const snapshot = await state(a);
    assert.equal(snapshot.players.length, 2);
    for (const player of [a, b]) {
        assert.equal(JSON.stringify(snapshot).includes(player.playerToken), false);
    }
    await state(null, 403);
    await post("/move", b, { row: 0, col: 0 }, 409);
    await post("/move", a, { row: 0, col: 0 });
    await post("/leave-room", b, { playerId: a.playerId }, 403);
    assert.equal((await state(b)).moveHistory.length, 1);
    await post("/leave-room", b);
    await state(b, 403);
    assert.equal((await state(a)).phase, "waiting");
    await post("/leave-room", a);
    await state(a, 404);
});

test("undo, restart and resize require the other player", async t => {
    for (const path of ["/undo", "/restart", "/change-board-size"]) {
        const { a, b, post } = await game(t);
        await post("/move", a, { row: 0, col: 0 });
        const proposal = (await post(path, a, { action: "propose", boardSize: 9 })).state.proposal;
        const approve = { action: "approve", proposalId: proposal.id };
        await post(path, a, approve, 403);
        const { state } = await post(path, b, approve);
        assert.equal(state.boardSize, path === "/change-board-size" ? 9 : 7);
        assert.equal(state.phase, path === "/undo" ? "playing" : "color_selection");
        assert.deepEqual(state.moveHistory, []);
    }
});

test("13x13 rooms accept the last row and column, undo and negotiated resizing", async t => {
    const { a, b, post, state } = await game(t, 13);
    await post("/move", a, { row: 13, col: 12 }, 400);
    await post("/move", a, { row: 12, col: 12 });
    await post("/move", b, { row: 11, col: 12 }, 400);
    await post("/move", b, { row: 11, col: 11 });
    const undo = (await post("/undo", b, { action: "propose" })).state.proposal;
    await post("/undo", a, { action: "approve", proposalId: undo.id });
    const snapshot = await state(b);
    assert.equal(snapshot.board[12][12], 1);
    assert.equal(snapshot.board[11][11], 0);
    for (const boardSize of [9, 13]) {
        const proposal = (await post("/change-board-size", a, { action: "propose", boardSize })).state.proposal;
        const { state } = await post("/change-board-size", b, { action: "approve", proposalId: proposal.id });
        assert.equal(state.boardSize, boardSize);
        assert.equal(state.board.flat().length, boardSize ** 2);
        assert.deepEqual(state.moveHistory, []);
    }
});

test("entry keys make create/join idempotent and cancellation works before or after entry", async t => {
    const { request } = await setup(t);
    const hostKey = "a".repeat(64), guestKey = "b".repeat(64), cancelledKey = "c".repeat(64);
    const host = await request("/create-room", { boardSize: 11, entryKey: hostKey });
    assert.deepEqual(await request("/create-room", { boardSize: 11, entryKey: hostKey }), host);
    const guest = await request("/join-room", { code: host.code, entryKey: guestKey });
    assert.deepEqual(await request("/join-room", { code: host.code, entryKey: guestKey }), guest);
    const state = () => request("/room-state?room=" + host.code, undefined, host);
    assert.equal((await state()).players.length, 2);
    assert.ok(!JSON.stringify(await state()).includes(guestKey));
    await request("/cancel-entry", { entryKey: guestKey });
    assert.equal((await state()).players.length, 1);
    await request("/join-room", { code: host.code, entryKey: guestKey }, null, 403);
    await request("/cancel-entry", { entryKey: cancelledKey });
    await request("/create-room", { entryKey: cancelledKey }, null, 403);
    await request("/cancel-entry", { entryKey: hostKey });
    await request("/room-state?room=" + host.code, undefined, host, 404);
});

test("revisions reject stale writes and proposal IDs reject stale approvals", async t => {
    const { a, b, post, state } = await game(t);
    const initial = await state(a);
    const moved = (await post("/move", a, { row: 3, col: 3, expectedRevision: initial.revision })).state;
    assert.ok(moved.revision > initial.revision);
    await post("/move", b, { row: 0, col: 0, expectedRevision: initial.revision }, 409);
    const first = (await post("/undo", a, { action: "propose" })).state.proposal;
    await post("/restart", b, { action: "propose" }, 409);
    await post("/undo", b, { action: "cancel", proposalId: first.id }, 403);
    await post("/move", b, { row: 0, col: 0 });
    assert.equal((await state(a)).proposal, null);
    await post("/move", a, { row: 3, col: 4 });
    const second = (await post("/undo", a, { action: "propose" })).state.proposal;
    assert.notEqual(second.id, first.id);
    await post("/undo", b, { action: "approve", proposalId: first.id }, 409);
    assert.equal((await state(a)).moveHistory.length, 3);
    await post("/undo", a, { action: "cancel", proposalId: second.id });
    assert.equal((await state(b)).proposal, null);
});

test("offline seats reconnect during grace period, then guest is released or host room dissolved", async t => {
    const { a, b, state, advance } = await game(t);
    advance(0.5);
    const offline = await state(a);
    assert.equal(offline.players.find(p => p.id === b.playerId).connected, false);
    const back = await state(b);
    assert.equal(back.players.find(p => p.id === b.playerId).connected, true);
    assert.ok(back.revision > offline.revision);
    advance(4);
    await state(a);
    advance(1);
    const waiting = await state(a);
    assert.equal(waiting.phase, "waiting");
    assert.equal(waiting.players.length, 1);
    await state(b, 403);
    advance(5);
    await state(a, 404);

    const other = await game(t);
    other.advance(4);
    await other.state(other.b);
    other.advance(1);
    await other.state(other.b, 404);
});

test("finish a game and vote for a rematch", async t => {
    const { a, b, post, state } = await game(t);
    let s = await state(a);
    while (!s.gameOver) {
        const cell = s.board.flat().findIndex((_, i) =>
            isLegalMove(s.board, Math.floor(i / 7), i % 7, s.currentPlayer));
        assert.ok(cell >= 0);
        s = (await post("/move", s.currentPlayer === 1 ? a : b,
            { row: Math.floor(cell / 7), col: cell % 7 })).state;
    }
    const rematch = await post("/rematch", a, { action: "propose" });
    assert.ok(rematch.state.gameOver);
    assert.equal((await post("/rematch", b, { action: "approve", proposalId: rematch.state.proposal.id })).state.phase, "color_selection");
});

test("public files include AI dependencies and exclude development files", async t => {
    const { base, request } = await setup(t);
    for (const path of ["/", "/rules.js", "/az_web/worker.mjs", "/mcts/chess-engine.js",
        "/alphazero/vendor/chess-engine.mjs", "/az_web/endgame.mjs", "/az_web/download.mjs", "/az_web/models/manifest.json"]) {
        const res = await fetch(base + path);
        assert.equal(res.status, 200);
        await res.text();
    }
    const model = require("./az_web/models/manifest.json").models[13];
    const weights = await fetch(base + "/az_web/models/" + model.path + "?v=" + model.sha256);
    assert.equal(weights.status, 200);
    assert.equal(weights.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(Number(weights.headers.get("content-length")), model.bytes);
    assert.equal((await weights.arrayBuffer()).byteLength, model.bytes);
    for (const path of ["/server.js", "/README.md", "/az_web/check.mjs"]) {
        await request(path, undefined, null, 404);
    }
});

test("only versioned AI assets receive long-lived caching", async t => {
    const { base } = await setup(t);
    const model = require("./az_web/models/manifest.json").models[7];
    for (const [path, cache] of [
        ["/", "no-cache"],
        ["/az_web/models/manifest.json", "no-cache"],
        ["/az_web/models/" + model.path, "no-cache"],
        ["/az_web/models/" + model.path + "?v=other", "no-cache"],
        ["/az_web/runtime/ort.wasm.min.mjs", "no-cache"],
        ["/az_web/runtime/ort.wasm.min.mjs?v=1.23.2", "public, max-age=31536000, immutable"],
        ["/az_web/runtime/ort.wasm.min.mjs?v=other", "no-cache"]
    ]) {
        const response = await fetch(base + path);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), cache);
        await response.arrayBuffer();
    }
});

test("JSON bounds, origin, quota and waiting room expiry", async t => {
    const { request, advance } = await setup(t);
    await request("/create-room", "{", null, 400);
    await request("/create-room", " ".repeat(8193), null, 413);
    await request("/create-room", {}, null, 403, { Origin: "https://other.invalid" });
    await request("/join-room", { code: 1 }, null, 400);
    const { code } = await request("/create-room", {});
    for (let i = 0; i < 6; i++) await request("/create-room", {});
    await request("/create-room", {}, null, 429);
    advance(6);
    await request("/join-room", { code }, null, 404);
    await request("/create-room", {});
});

test("inactive games expire even when both players poll", async t => {
    const { a, b, state, advance } = await game(t);
    for (let i = 0; i < 14; i++) {
        advance(4);
        await state(a);
        await state(b);
    }
    advance(4);
    await state(a, 404);
});

test("proxy mode requires a client address and separates quotas", async t => {
    const { request } = await setup(t, { proxy: true });
    await request("/create-room", {}, null, 400);
    const first = { "X-Real-IP": "192.0.2.1" };
    for (let i = 0; i < 10; i++) await request("/create-room", {}, null, 200, first);
    await request("/create-room", {}, null, 429, first);
    await request("/create-room", {}, null, 200, { "X-Real-IP": "192.0.2.2" });
    const direct = await setup(t);
    for (let i = 0; i < 10; i++) await direct.request("/create-room", {});
    await direct.request("/create-room", {}, null, 429, first);
});

test("configured site requires matching Host", async t => {
    const { request } = await setup(t, { origin: "https://chess.example.com" });
    await request("/create-room", {}, null, 403, { Origin: "https://chess.example.com" });
});
