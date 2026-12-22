const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

// Exercise the real page's loading state transitions without a browser or wall-clock delay.
function setup({ startAi = true, sessionStorage, localStorage, fetch, location } = {}) {
    class Element {
        constructor(value = "") {
            this.value = value;
            this.listeners = {};
            this.dataset = {};
            const classes = new Set();
            this.classList = { add: (...names) => names.forEach(name => classes.add(name)),
                remove: (...names) => names.forEach(name => classes.delete(name)),
                toggle(name, force = !classes.has(name)) { if (force) classes.add(name); else classes.delete(name); },
                contains: name => classes.has(name) };
            this.style = { setProperty(name, value) { this[name] = String(value); } };
            this.children = [];
        }
        addEventListener(type, fn) { this.listeners[type] = fn; }
        click() { this.listeners.click?.(); }
        set innerHTML(value) { this.children = []; }
        appendChild(child) {
            if (child.parentNode) {
                const siblings = child.parentNode.children;
                siblings.splice(siblings.indexOf(child), 1);
            }
            this.children.push(child);
            child.parentNode = this;
        }
        showModal() { this.open = true; }
        close() {
            this.open = false;
            this.listeners.close?.();
        }
        querySelector() { return null; }
        scrollTo() {}
    }
    const elements = new Map(Object.entries({ boardSize: "9", gameMode: "pvp", playerColorSelect: "1", aiDifficulty: "medium" })
        .map(([key, value]) => [key, new Element(value)]));
    const workers = [];
    class Worker {
        constructor() { this.listeners = {}; workers.push(this); }
        addEventListener(type, fn) { this.listeners[type] = fn; }
        removeEventListener(type) { delete this.listeners[type]; }
        postMessage(message) { this.request = message; }
        terminate() { this.terminated = true; }
        reply(message) {
            this.listeners.message?.({ data: { requestId: this.request.requestId, gameId: this.request.gameId, ...message } });
        }
    }
    const timers = new Map();
    let id = 0;
    const mediaQuery = { addEventListener(type, fn) { this[type] = fn; } };
    const context = vm.createContext({
        ZoneLockRules: require("../rules.js"), Worker,
        matchMedia: () => mediaQuery,
        document: {
            body: new Element(), documentElement: new Element(), createElement: () => new Element(), querySelector: () => null,
            getElementById(key) {
                if (!elements.has(key)) elements.set(key, new Element());
                return elements.get(key);
            }
        },
        localStorage: localStorage || { getItem: () => null, setItem() {}, removeItem() {} },
        sessionStorage, fetch, location, URL, AbortSignal, crypto: require("node:crypto").webcrypto, alert() {}, confirm: () => true,
        setInterval(fn, delay) { timers.set(++id, { fn, delay }); return id; },
        clearInterval(timer) { timers.delete(timer); },
        setTimeout(fn, delay) { timers.set(++id, { fn, delay }); return id; },
        clearTimeout(timer) { timers.delete(timer); },
        console
    });
    const run = source => vm.runInContext(source, context);
    run(fs.readFileSync(path.join(__dirname, "../script.js"), "utf8"));
    if (startAi) run("gameModeSelect.value='ai'; aiDifficultySelect.value='alphazero'; initializeGame()");
    return {
        run, workers, mediaQuery,
        fireTimers(delay) {
            for (const [key, timer] of [...timers]) if (timer.delay === delay) {
                timers.delete(key);
                timer.fn();
            }
        }
    };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

function storage() {
    const values = new Map();
    return {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, String(value)),
        removeItem: key => values.delete(key)
    };
}

test("online room survives refresh and transient network errors using the original seat", async t => {
    const { createServer } = require("../server.js");
    const { server } = createServer({ origin: "" });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => { server.close(); server.closeAllConnections(); });
    const location = new URL(`http://127.0.0.1:${server.address().port}/`);
    const sessionStorage = storage();
    const localStorage = storage();
    let offline = false;
    const options = { startAi: false, sessionStorage, localStorage, location,
        fetch: (url, init) => offline ? Promise.reject(new Error("offline")) : globalThis.fetch(url, init) };
    async function post(route, body, token) {
        const response = await globalThis.fetch(new URL(route, location), {
            method: "POST", headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
            body: JSON.stringify(body)
        });
        const data = await response.json();
        assert.equal(response.status, 200, data.error);
        return data;
    }
    async function reload() {
        const page = setup(options);
        // A reload starts the first GET automatically; wait for it to settle.
        while (page.run("pollingToken !== null")) await flush();
        return page.run;
    }
    const { code } = await post("/create-room", { boardSize: 13 });
    let { run } = setup(options);
    run("gameModeSelect.value='online'; initializeGame()");
    await run(`joinServerRoom('${code}')`);
    assert.equal(run("boardDiv.children.length"), 169);
    const credentials = JSON.parse(sessionStorage.getItem("zoneLockOnlineSession"));
    assert.equal(credentials.code, code);
    assert.equal(JSON.stringify(localStorage.getItem("boardGameState")).includes(credentials.token), false);

    run = await reload();
    assert.equal(run("onlinePlayerId"), credentials.playerId);
    assert.equal(run("onlinePhase"), "waiting");
    assert.equal(run("boardSize"), 13);
    assert.equal(run("createRoomBtn.disabled"), true);
    const guest = await post("/join-room", { code });
    const hostAction = (route, data = {}) => post(route, { code, playerId: credentials.playerId, ...data }, credentials.token);
    const guestAction = (route, data = {}) => post(route, { code, playerId: guest.playerId, ...data }, guest.playerToken);
    await hostAction("/choose-color", { color: 2 });
    run = await reload();
    assert.equal(run("onlinePhase"), "color_selection");
    assert.equal(run("chooseWhiteBtn.disabled"), true);
    assert.match(run("colorStatus.textContent"), /你已选择 白棋/);
    await guestAction("/choose-color", { color: 1 });
    await guestAction("/move", { row: 6, col: 6 });
    run = await reload();
    assert.equal(run("onlineColor"), 2);
    assert.equal(run("isOnlineMyTurn"), true);
    assert.equal(run("moveHistory.length"), 1);
    assert.equal(run("board[6][6]"), 1);
    await hostAction("/move", { row: 0, col: 0 });
    const undo = await hostAction("/undo", { action: "propose" });
    run = await reload();
    assert.equal(run("moveHistory.length"), 2);
    assert.match(run("onlineStatus.textContent"), /已提议悔棋/);

    offline = true;
    run = await reload();
    assert.equal(run("onlineSyncPending"), true);
    assert.match(run("onlineStatus.textContent"), /正在重连/);
    assert.equal(run("boardSizeSelect.disabled"), true);
    assert.ok(sessionStorage.getItem("zoneLockOnlineSession"));
    offline = false;
    await run("pollServerState()");
    assert.equal(run("onlineSyncPending"), false);
    assert.equal(run("moveHistory.length"), 2);
    assert.equal(run("boardSizeSelect.disabled"), false);

    let { state } = await guestAction("/undo", { action: "reject", proposalId: undo.state.proposal.id });
    const { isLegalMove } = require("../rules.js");
    while (!state.gameOver) {
        const action = state.currentPlayer === 1 ? guestAction : hostAction;
        const row = state.board.findIndex((cells, r) => cells.some((_, c) => isLegalMove(state.board, r, c, state.currentPlayer)));
        const col = state.board[row].findIndex((_, c) => isLegalMove(state.board, row, c, state.currentPlayer));
        ({ state } = await action("/move", { row, col }));
    }
    await hostAction("/rematch", { action: "propose" });
    run = await reload();
    assert.equal(run("gameOver"), true);
    assert.equal(run("moveHistory.length"), state.moveHistory.length);
    assert.equal(run("leaveRoomBtn.classList.contains('hidden')"), false);
    assert.match(run("turnText.textContent"), /游戏结束/);
    assert.match(run("onlineStatus.textContent"), /等待对方同意/);

    // Closing the result dialog is still allowed; restart can accept a rematch.
    run("document.getElementById('closeResultBtn').click()");
    await run("respondToProposal(onlineState.proposal, 'cancel')");
    while (run("pollingToken !== null")) await flush();
    await guestAction("/rematch", { action: "propose" });
    await run("pollServerState()");
    assert.equal(run("overlay.classList.contains('hidden')"), true);
    run("restartBtn.click()");
    while (run("onlineMutation !== null || pollingToken !== null")) await flush();
    assert.equal(run("onlinePhase"), "color_selection");
    assert.equal(run("gameOver"), false);

    await guestAction("/leave-room");
    await run("pollServerState()");
    assert.equal(run("onlinePhase"), "waiting");
    assert.ok(sessionStorage.getItem("zoneLockOnlineSession"));
    run = await reload();
    assert.equal(run("onlinePlayerId"), credentials.playerId);
    await run("leaveRoom()");
    assert.equal(sessionStorage.getItem("zoneLockOnlineSession"), null);
    run = await reload();
    assert.equal(run("onlineRoomCode"), null);
    // A stale credential (for example after server-side room expiry) must not loop forever.
    sessionStorage.setItem("zoneLockOnlineSession", JSON.stringify(credentials));
    run = await reload();
    assert.equal(run("onlineRoomCode"), null);
    assert.equal(sessionStorage.getItem("zoneLockOnlineSession"), null);
    assert.equal(run("onlinePollingTimer"), null);
});

test("online entry, delayed snapshots, proposal retry and offline exit are race safe", async t => {
    const { createServer } = require("../server.js");
    const { server } = createServer({ origin: "" });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => { server.close(); server.closeAllConnections(); });
    const location = new URL(`http://127.0.0.1:${server.address().port}/`);
    const sessionStorage = storage(), localStorage = storage();
    let offline = false, lostEntry = false, holdPoll = false, holdJoin = false, failVote = false;
    let releasePoll, releaseJoin, pollReady, joinReady;
    const options = { startAi: false, sessionStorage, localStorage, location, fetch: async (url, init) => {
        if (offline || (failVote && url.pathname === "/undo")) throw new Error("offline");
        const response = await globalThis.fetch(url, init);
        if (lostEntry && url.pathname === "/create-room") { lostEntry = false; throw new Error("response lost"); }
        if (holdPoll && url.pathname === "/room-state") await new Promise(resolve => { releasePoll = resolve; pollReady(); });
        if (holdJoin && url.pathname === "/join-room") await new Promise(resolve => { releaseJoin = resolve; joinReady(); });
        return response;
    } };
    async function request(route, body, token, status = 200) {
        const response = await globalThis.fetch(new URL(route, location), {
            method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
            body: body ? JSON.stringify(body) : undefined
        });
        const data = await response.json();
        assert.equal(response.status, status, data.error);
        return data;
    }
    async function until(run, expression) {
        const limit = Date.now() + 3000;
        while (!run(expression)) {
            assert.ok(Date.now() < limit, expression);
            await flush();
        }
    }
    let page = setup(options), run = page.run;
    run("gameModeSelect.value='online'; initializeGame(); boardSizeSelect.value='13'; boardSizeSelect.listeners.change()");
    assert.equal(run("boardSize"), 13);
    assert.equal(run("boardDiv.children.some(cell => cell.classList.contains('legal-move'))"), false);
    lostEntry = true;
    const first = run("createRoom()");
    assert.equal(run("createRoomBtn.disabled"), true);
    assert.equal(run("createRoom()"), undefined);
    await first;
    assert.ok(run("onlineEntry !== null"));
    page.fireTimers(1000);
    await until(run, "onlineEntry === null && pollingToken === null && onlineState !== null");
    const host = JSON.parse(sessionStorage.getItem("zoneLockOnlineSession"));
    const { code } = host;
    assert.equal(run("onlineState.players.length"), 1);
    assert.equal(run("boardSize"), 13);
    assert.equal(run("boardDiv.children.some(cell => cell.classList.contains('legal-move'))"), false);

    const guest = await request("/join-room", { code });
    const action = (player, route, data) => request(route, { code, playerId: player.playerId, ...data }, player.token || player.playerToken);
    await action(host, "/choose-color", { color: 1 });
    await action(guest, "/choose-color", { color: 2 });
    await run("pollServerState()");
    holdPoll = true;
    const oldReady = new Promise(resolve => { pollReady = resolve; });
    const old = run("pollServerState()");
    await oldReady;
    holdPoll = false;
    await run("sendOnlineMove(6,6)");
    assert.equal(run("moveHistory.length"), 1);
    releasePoll();
    await old;
    assert.equal(run("moveHistory.length"), 1);
    assert.equal(run("isOnlineMyTurn"), false);
    run("let historyUpdates = 0; const originalHistoryUpdate = updateHistoryList; updateHistoryList = () => { historyUpdates++; originalHistoryUpdate(); }");
    await run("pollServerState()");
    assert.equal(run("historyUpdates"), 0);

    await action(guest, "/move", { row: 0, col: 0 });
    const undo = (await action(guest, "/undo", { action: "propose" })).state.proposal;
    await run("pollServerState()");
    assert.match(run("confirmMessage.textContent"), /悔掉上一步/);
    failVote = true;
    run("confirmOkBtn.onclick()");
    await until(run, "onlineMutation === null && onlineSyncPending");
    failVote = false;
    await run("pollServerState()");
    assert.equal(run("confirmModal.classList.contains('hidden')"), false);
    assert.equal(run("activeProposalPrompt.id"), undo.id);
    // The proposer can cancel while a confirmation is displayed.
    await action(guest, "/undo", { action: "cancel", proposalId: undo.id });
    await run("pollServerState()");
    assert.equal(run("confirmModal.classList.contains('hidden')"), true);
    const next = await action(guest, "/restart", { action: "propose" });
    await run("pollServerState()");
    assert.equal(run("activeProposalPrompt.id"), next.state.proposal.id);
    run("confirmCancelBtn.onclick()");
    await until(run, "onlineState.proposal === null && onlineMutation === null && pollingToken === null");

    offline = true;
    await run("pollServerState()");
    const firstRetry = run("retryPollAt");
    await run("pollServerState()");
    assert.ok(run("retryPollAt") > firstRetry);
    await run("leaveRoom()");
    assert.equal(sessionStorage.getItem("zoneLockOnlineSession"), null);
    assert.ok(sessionStorage.getItem("zoneLockPendingLeaves"));
    offline = false;
    page = setup(options); run = page.run;
    await until(run, "pendingLeaves.length === 0 && !processingLeaves");
    assert.equal(sessionStorage.getItem("zoneLockPendingLeaves"), null);
    await request("/room-state?room=" + code, undefined, guest.playerToken, 404);

    const other = await request("/create-room", { boardSize: 7 });
    const otherHost = await request("/join-room", { code: other.code });
    run("gameModeSelect.value='online'; initializeGame()");
    holdJoin = true;
    const joinStarted = new Promise(resolve => { joinReady = resolve; });
    const joining = run(`joinServerRoom('${other.code}')`);
    await joinStarted;
    run("gameModeSelect.value='pvp'; gameModeSelect.listeners.change()");
    await until(run, "pendingLeaves.length === 0 && !processingLeaves");
    holdJoin = false;
    releaseJoin();
    await joining;
    assert.equal(run("isOnlineMode"), false);
    assert.equal(run("onlineRoomCode"), null);
    assert.equal(run("onlinePollingTimer"), null);
    const remaining = await request("/room-state?room=" + other.code, undefined, otherHost.playerToken);
    assert.equal(remaining.players.length, 1);
});

test("page layout changes only when the full board and fixed-width panels fit", () => {
    const { run } = setup();
    const cases = [
        [951, 600, 332, 280, 20, true, "one"],
        [952, 600, 332, 280, 20, true, "two"],
        [1251, 600, 332, 280, 20, true, "two"],
        [1252, 600, 332, 280, 20, true, "three"],
        [1252, 600, 332, 280, 20, false, "two"],
        [822, 470, 332, 280, 20, false, "two"],
        [821, 470, 332, 280, 20, false, "one"],
        [374, 374, 332, 280, 12, false, "one"],
        [952, 600.2, 332, 280, 20, true, "one"]
    ];
    for (const [width, board, side, info, gap, showRules, expected] of cases) {
        assert.equal(run(`selectPageLayout(${width}, ${board}, ${side}, ${info}, ${gap}, ${showRules})`), expected);
    }
});

test("measured widths update the actual page layout without touching the game", () => {
    const { run } = setup();
    run(`
        gameModeSelect.value='pvp'; initializeGame(); handleMove(4,4);
        let availableWidth = 951;
        let rulesVisible = true;
        document.body.getBoundingClientRect = () => ({ width: availableWidth });
        document.getElementById("boardContainer").getBoundingClientRect = () => ({ width: 600 });
        globalThis.getComputedStyle = element => ({
            getPropertyValue: name => name === "--side-width" ? "332px" : "280px",
            columnGap: "20px",
            display: element === infoPanel && !rulesVisible ? "none" : "flex"
        });
    `);
    for (const [width, showRules, expected] of [
        [951, true, "one"], [952, true, "two"], [1252, true, "three"],
        [1252, false, "two"], [951, false, "one"]
    ]) {
        run(`availableWidth=${width}; rulesVisible=${showRules}; updatePageLayout()`);
        assert.equal(run("document.getElementById('mainArea').dataset.layout"), expected);
        assert.equal(run("moveHistory.length"), 1);
    }
});

test("rules dialog shares content and preserves the current game on close and resize", () => {
    const { run, mediaQuery } = setup();
    run("gameModeSelect.value='pvp'; initializeGame(); handleMove(4,4)");
    run("infoPanel.appendChild(rulesContent); document.getElementById('rulesBtn').click()");
    assert.equal(run("rulesDialog.open"), true);
    assert.ok(run("rulesContent.parentNode === rulesDialogBody"));
    run("document.getElementById('closeRulesBtn').click()");
    assert.equal(run("rulesDialog.open"), false);
    assert.ok(run("rulesContent.parentNode === infoPanel"));
    assert.equal(run("moveHistory.length"), 1);

    run("document.getElementById('rulesBtn').click()");
    mediaQuery.change({ matches: true });
    assert.equal(run("rulesDialog.open"), true);
    mediaQuery.change({ matches: false });
    assert.equal(run("rulesDialog.open"), false);
    assert.ok(run("rulesContent.parentNode === infoPanel"));
    assert.equal(run("moveHistory.length"), 1);
});

test("all board sizes render the matching grid and coordinate labels", () => {
    const { run } = setup();
    run("gameModeSelect.value='pvp'");
    for (const size of [7, 9, 11, 13, 7]) {
        run(`boardSizeSelect.value='${size}'; initializeGame()`);
        assert.equal(run("document.documentElement.style['--board-size']"), String(size));
        assert.equal(run("boardDiv.children.length"), size * size);
        assert.equal(run("columnLabelsDiv.children.length"), size);
        assert.equal(run("rowLabelsDiv.children.length"), size);
        assert.equal(run("columnLabelsDiv.children.at(-1).textContent"), String.fromCharCode(64 + size));
        assert.equal(run("rowLabelsDiv.children.at(-1).textContent"), size);
    }
});

test("automatic terminal fill refreshes legal move counts and undo restores them", () => {
    const { run } = setup();
    run("gameModeSelect.value='pvp'; boardSizeSelect.value='7'; initializeGame()");
    assert.equal(run("moveCountText.textContent"), "黑棋可下：49    |    白棋可下：49");
    run(`while (!gameOver) {
        const moves = getLegalMoves(currentPlayer);
        const { row, col } = moves[Math.min(1, moves.length - 1)];
        handleMove(row, col);
    }`);
    assert.ok(run("board.flat().filter(Boolean).length > moveHistory.length"), "game includes automatic fill");
    assert.equal(run("moveCountText.textContent"), "黑棋可下：0    |    白棋可下：0");
    assert.match(run("turnText.textContent"), /^游戏结束：/);
    run("undoMove()");
    assert.equal(run("gameOver"), false);
    assert.ok(run("countLegalMoves(PLAYER_BLACK) > 0 && countLegalMoves(PLAYER_WHITE) > 0"));
    assert.equal(run("moveCountText.textContent"), run("`黑棋可下：${countLegalMoves(PLAYER_BLACK)}    |    白棋可下：${countLegalMoves(PLAYER_WHITE)}`"));
});

test("slow preparation warns without cancellation; retry preserves moves and resumes AI", async () => {
    const { run, workers, fireTimers } = setup();
    const first = workers[0];
    first.reply({ type: "progress", phase: "runtime", received: 2, total: 10 });
    assert.match(run("alphaZeroStatus.textContent"), /20%/);
    fireTimers(30000);
    fireTimers(60000);
    assert.equal(run("alphaZeroRetry.hidden"), false);
    assert.equal(first.terminated, undefined);
    first.reply({ type: "progress", phase: "runtime", received: 3, total: 10 });
    assert.equal(run("alphaZeroRetry.hidden"), true);

    run("handleMove(4,4)");
    fireTimers(0);
    first.reply({ type: "error", error: "HTTP 503" });
    await flush();
    assert.equal(run("moveHistory.length"), 1);
    assert.equal(run("aiThinking"), false);
    assert.match(run("alphaZeroStatus.textContent"), /HTTP 503/);
    assert.equal(run("alphaZeroRetry.hidden"), false);

    run("alphaZeroRetry.click()");
    fireTimers(0);
    const second = workers[1];
    second.reply({ type: "ready" });
    await flush();
    assert.equal(second.request.type, "choose");
    second.reply({ type: "result", row: 0, col: 0 });
    await flush();
    assert.equal(run("moveHistory.length"), 2);
    assert.equal(run("alphaZeroRetry.hidden"), true);
    assert.equal(run("aiModel.ready"), true);
});

test("same-size restart preserves preparation; changing size cancels it", async () => {
    const { run, workers } = setup();
    run("initializeGame()");
    assert.equal(workers.length, 1);
    run("boardSizeSelect.value='7'; initializeGame()");
    await flush();
    assert.equal(workers[0].terminated, true);
    assert.equal(workers.length, 2);
    workers[1].reply({ type: "ready" });
    await flush();
    assert.equal(run("aiModel.size"), 7);
    assert.equal(run("aiModel.ready"), true);
    assert.equal(run("aiLoadError"), null);
});
