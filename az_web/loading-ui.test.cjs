const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

// Exercise the real page's loading state transitions without a browser or wall-clock delay.
function setup() {
    class Element {
        constructor(value = "") {
            this.value = value;
            this.listeners = {};
            this.classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
            this.style = { setProperty() {} };
        }
        addEventListener(type, fn) { this.listeners[type] = fn; }
        click() { this.listeners.click?.(); }
        appendChild() {}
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
    const context = vm.createContext({
        ZoneLockRules: require("../rules.js"), Worker,
        document: {
            body: new Element(), documentElement: new Element(), createElement: () => new Element(), querySelector: () => null,
            getElementById(key) {
                if (!elements.has(key)) elements.set(key, new Element());
                return elements.get(key);
            }
        },
        localStorage: { getItem: () => null, setItem() {} },
        setTimeout(fn, delay) { timers.set(++id, { fn, delay }); return id; },
        clearTimeout(timer) { timers.delete(timer); },
        console
    });
    const run = source => vm.runInContext(source, context);
    run(fs.readFileSync(path.join(__dirname, "../script.js"), "utf8"));
    run("gameModeSelect.value='ai'; aiDifficultySelect.value='alphazero'; initializeGame()");
    return {
        run, workers,
        fireTimers(delay) {
            for (const [key, timer] of [...timers]) if (timer.delay === delay) {
                timers.delete(key);
                timer.fn();
            }
        }
    };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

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
