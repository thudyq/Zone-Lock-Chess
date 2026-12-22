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
            this.dataset = {};
            this.classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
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
        localStorage: { getItem: () => null, setItem() {} },
        setTimeout(fn, delay) { timers.set(++id, { fn, delay }); return id; },
        clearTimeout(timer) { timers.delete(timer); },
        console
    });
    const run = source => vm.runInContext(source, context);
    run(fs.readFileSync(path.join(__dirname, "../script.js"), "utf8"));
    run("gameModeSelect.value='ai'; aiDifficultySelect.value='alphazero'; initializeGame()");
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
