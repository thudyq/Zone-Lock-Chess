const http = require("http");
const fs = require("fs");
const path = require("path");
const { BOARD_SIZES, DEFAULT_BOARD_SIZE, isLegalMove, replayMoves } = require("./rules.js");

const DEFAULT_PORT = 3000;
const ROOM_CODE_LENGTH = 6;
const minute = 60_000;
const OFFLINE_AFTER = 30_000;
const SEAT_TIMEOUT = 5 * minute;

const { randomInt, randomUUID, randomBytes } = require("node:crypto");
const { isIP } = require("node:net");
const { pipeline } = require("node:stream/promises");

function generateRoomCode() {
    const CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code = "";
    for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
        code += CHARS[randomInt(CHARS.length)];
    }
    return code;
}

function createBoard(size) {
    const board = [];
    for (let row = 0; row < size; row++) {
        board[row] = new Array(size).fill(0);
    }
    return board;
}

function createRoom(rooms, boardSize, now) {
    let code = generateRoomCode();
    while (rooms.has(code)) {
        code = generateRoomCode();
    }

    const room = {
        active: now,
        revision: 0,
        round: 0,
        code,
        boardSize,
        players: [],
        hostId: null,
        board: createBoard(boardSize),
        currentPlayer: 1,
        gameOver: false,
        winner: null,
        moveHistory: [],
        proposal: null,
        phase: "waiting"
    };

    rooms.set(code, room);
    return room;
}

function resetRoom(room) {
    room.round++;
    room.board = createBoard(room.boardSize);
    room.currentPlayer = 1;
    room.gameOver = false;
    room.winner = null;
    room.moveHistory = [];
    room.proposal = null;

    // ==================== 重置颜色选择阶段 ====================
    room.phase = "color_selection";
    room.players.forEach((p) => {
        p.color = null;
        p.selectedColor = null;
    });
}

function undoLastMove(room) {
    if (room.moveHistory.length === 0) return;

    room.moveHistory.pop();
    const position = replayMoves(room.boardSize, room.moveHistory);
    room.board = position.board;
    room.currentPlayer = position.currentPlayer;
    room.gameOver = position.gameOver;
    room.winner = position.winner;
}

function getRoomState(room, playerId) {
    const player = room.players.find((entry) => entry.id === playerId);

    return {
        code: room.code,
        revision: room.revision,
        round: room.round,
        boardSize: room.boardSize,
        board: room.board,
        currentPlayer: room.currentPlayer,
        gameOver: room.gameOver,
        winner: room.winner,
        moveHistory: room.moveHistory,
        players: room.players.map((entry) => ({
            id: entry.id,
            color: entry.color,
            selectedColor: entry.selectedColor,
            connected: entry.connected
        })),
        hostId: room.hostId,
        myColor: player ? player.color : null,
        status: room.phase,
        phase: room.phase,
        proposal: room.proposal
    };
}

class RequestError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function check(condition, status = 400, message = "请求参数错误") {
    if (!condition) throw new RequestError(status, message);
}

function negotiate(room, player, route, body) {
    const kind = { "/restart": "restart", "/undo": "undo", "/change-board-size": "resize", "/rematch": "rematch" }[route];
    if (body.action === "propose") {
        check(!room.proposal, 409, "已有待处理的提议");
        if (kind === "resize") check(BOARD_SIZES.includes(body.boardSize) && body.boardSize !== room.boardSize);
        if (kind === "rematch") check(room.gameOver, 409, "对局尚未结束");
        if (kind === "undo") {
            check(room.moveHistory.at(-1)?.player === player.color && player.color !== null,
                403, "只有最后落子的一方可以发起悔棋");
        }
        room.proposal = { id: randomUUID(), kind, by: player.id,
            ...(kind === "resize" && { boardSize: body.boardSize }) };
        return;
    }
    check(["approve", "reject", "cancel"].includes(body.action));
    const proposal = room.proposal;
    check(proposal && proposal.kind === kind && proposal.id === body.proposalId, 409, "提议已失效");
    check(body.action === "cancel" ? proposal.by === player.id : proposal.by !== player.id,
        403, "不能操作该提议");
    room.proposal = null;
    if (body.action === "approve") {
        if (kind === "undo") undoLastMove(room);
        else {
            if (kind === "resize") room.boardSize = proposal.boardSize;
            resetRoom(room);
        }
    }
}

function play(room, player, route, body) {
    const { color, row, col } = body;
    check(room.players.length === 2, 409, "请等待对手加入");
    switch (route) {
        case "/choose-color":
            check(room.phase === "color_selection" && [1, 2].includes(color));
            check(!room.players.some(p => p !== player && p.selectedColor === color),
                409, "该颜色已被对方选择");
            player.selectedColor = color;
            if (room.players.every(p => p.selectedColor !== null)) {
                for (const p of room.players) p.color = p.selectedColor;
                room.phase = "playing";
            }
            break;
        case "/move":
            check(room.phase === "playing" && !room.gameOver && room.currentPlayer === player.color,
                409, "当前不能落子");
            check(Number.isInteger(row) && Number.isInteger(col) && isLegalMove(room.board, row, col, player.color),
                400, "非法落子");
            room.moveHistory.push({ row, col, player: player.color });
            Object.assign(room, replayMoves(room.boardSize, room.moveHistory));
            // 下一手会使针对上一手的悔棋提议失效。
            if (room.proposal?.kind === "undo") room.proposal = null;
            break;
        case "/cancel-board-size-change":
            negotiate(room, player, "/change-board-size", { action: "cancel", proposalId: body.proposalId });
            break;
        default:
            negotiate(room, player, route, body);
    }
}

const routes = new Set(["/create-room", "/join-room", "/move", "/rematch", "/choose-color",
    "/restart", "/undo", "/change-board-size", "/cancel-board-size-change", "/leave-room", "/cancel-entry"]);

function removePlayer(rooms, room, player, now) {
    if (room.hostId === player.id) rooms.delete(room.code);
    else {
        room.players = room.players.filter(p => p !== player);
        resetRoom(room);
        room.phase = "waiting";
        room.active = now;
        room.revision++;
    }
}

function refreshRoom(rooms, room, now) {
    const ttl = [5, 15, 60][room.players.length] * minute;
    if (now - room.active >= ttl || room.players.some(p => p.id === room.hostId && now - p.seen >= SEAT_TIMEOUT)) {
        rooms.delete(room.code);
        return;
    }
    for (const player of [...room.players]) {
        if (now - player.seen >= SEAT_TIMEOUT) removePlayer(rooms, room, player, now);
        else if (player.connected && now - player.seen >= OFFLINE_AFTER) {
            player.connected = false;
            room.revision++;
        }
    }
}

function touchPlayer(room, player, now) {
    player.seen = now;
    if (!player.connected) {
        player.connected = true;
        room.revision++;
    }
}

function joinSeat(room, now, entryKey) {
    check(room.players.length < 2, 403, "房间已满");
    const player = { id: randomUUID(), token: randomBytes(32).toString("hex"), entryKey,
        color: null, selectedColor: null, seen: now, connected: true };
    room.players.push(player);
    if (room.players.length === 1) room.hostId = player.id;
    else room.phase = "color_selection";
    room.active = now;
    room.revision++;
    return player;
}

function entryResult(room, player) {
    return { code: room.code, playerId: player.id, playerToken: player.token,
        color: player.color, boardSize: room.boardSize, phase: room.phase };
}

function handleGame(rooms, cancelledEntries, route, body, authorization, now) {
    if (route === "/cancel-entry") {
        check(typeof body.entryKey === "string" && /^[a-f0-9]{64}$/.test(body.entryKey));
        // Remember cancellation even if the original request arrives after it.
        check(cancelledEntries.size < 10000 || cancelledEntries.has(body.entryKey), 503, "服务器繁忙");
        cancelledEntries.set(body.entryKey, now + SEAT_TIMEOUT);
        for (const room of rooms.values()) {
            const player = room.players.find(p => p.entryKey === body.entryKey);
            if (player) removePlayer(rooms, room, player, now);
        }
        return { success: true };
    }
    if (route === "/create-room" || route === "/join-room") {
        check(body.entryKey === undefined || (typeof body.entryKey === "string" && /^[a-f0-9]{64}$/.test(body.entryKey)));
        check(!body.entryKey || (cancelledEntries.get(body.entryKey) ?? 0) <= now, 403, "进入房间请求已取消");
    }
    if (route === "/create-room") {
        const size = body.boardSize === undefined ? DEFAULT_BOARD_SIZE : body.boardSize;
        check(BOARD_SIZES.includes(size), 400, "非法棋盘大小");
        if (body.entryKey) {
            for (const room of rooms.values()) {
                refreshRoom(rooms, room, now);
                if (!rooms.has(room.code) || room.creationKey !== body.entryKey) continue;
                const host = room.players.find(p => p.id === room.hostId);
                touchPlayer(room, host, now);
                return entryResult(room, host);
            }
        }
        check(rooms.size < 500, 503, "房间已达上限");
        const room = createRoom(rooms, size, now);
        if (body.entryKey) {
            room.creationKey = body.entryKey;
            return entryResult(room, joinSeat(room, now, body.entryKey));
        }
        return { code: room.code, boardSize: size };
    }

    check(typeof body.code === "string" && /^[A-HJ-NP-Z2-9]{6}$/i.test(body.code));
    const room = rooms.get(body.code.toUpperCase());
    check(room, 404, "房间不存在");
    refreshRoom(rooms, room, now);
    check(rooms.has(room.code), 404, "房间不存在");
    if (route === "/join-room") {
        const existing = body.entryKey && room.players.find(p => p.entryKey === body.entryKey);
        if (existing) {
            touchPlayer(room, existing, now);
            return entryResult(room, existing);
        }
        return entryResult(room, joinSeat(room, now, body.entryKey));
    }

    const player = room.players.find(p => authorization === "Bearer " + p.token);
    check(player && (route === "/room-state" || body.playerId === player.id), 403, "未授权");
    touchPlayer(room, player, now);
    if (route === "/room-state") return getRoomState(room, player.id);
    if (route === "/leave-room") {
        removePlayer(rooms, room, player, now);
        return { success: true };
    }
    if (body.expectedRevision !== undefined) {
        check(body.expectedRevision === room.revision, 409, "局面已变化，请同步后重试");
    }
    if (body.expectedRound !== undefined) check(body.expectedRound === room.round, 409, "对局已变化，请同步后重试");
    play(room, player, route, body);
    room.active = now;
    room.revision++;
    return { success: true, state: getRoomState(room, player.id) };
}

// 仅发布页面及其运行时依赖。请求路径不参与文件系统路径拼接。
const assets = new Map([
    "index.html", "script.js", "rules.js", "style.css", "mcts/chess-engine.js",
    "alphazero/vendor/chess-engine.mjs", "az_web/worker.mjs", "az_web/inference.mjs",
    "az_web/search.mjs", "az_web/endgame.mjs", "az_web/download.mjs", "az_web/models/manifest.json", "az_web/runtime/ort.wasm.min.mjs",
    "az_web/runtime/ort-wasm-simd-threaded.mjs", "az_web/runtime/ort-wasm-simd-threaded.wasm",
    "az_web/runtime/LICENSE", "az_web/runtime/ThirdPartyNotices.txt",
    ...Object.values(require("./az_web/models/manifest.json").models).map(model => {
        if (!/^[\w-]+\.onnx$/.test(model.path)) throw new Error("Invalid model path");
        return "az_web/models/" + model.path;
    })
].map(file => ["/" + file, path.join(__dirname, file)]));
assets.set("/", assets.get("/index.html"));

const mime = {
    ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript",
    ".mjs": "text/javascript", ".json": "application/json", ".wasm": "application/wasm"
};
const modelVersions = new Map(Object.values(require("./az_web/models/manifest.json").models)
    .map(model => ["/az_web/models/" + model.path, "?v=" + model.sha256]));

function json(res, status, value) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(value));
}

async function readBody(req) {
    check(/^application\/json(?:\s*;.*)?$/i.test(req.headers["content-type"]), 415, "需要 JSON");
    const chunks = [];
    let bytes = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        check(bytes <= 8192, 413, "请求过大");
        chunks.push(chunk);
    }
    let body;
    try {
        body = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
        throw new RequestError(400, "JSON 格式错误");
    }
    check(body && typeof body === "object" && !Array.isArray(body));
    return body;
}

function createServer({ clock = Date.now, origin = process.env.PUBLIC_ORIGIN, proxy = false } = {}) {
    if (origin && (!/^https?:\/\//.test(origin) || new URL(origin).origin !== origin)) {
        throw new Error("PUBLIC_ORIGIN 应为完整来源，不含路径");
    }
    const rooms = new Map();
    const cancelledEntries = new Map();
    const clients = new Map();

    function cleanup() {
        const now = clock();
        for (const room of rooms.values()) refreshRoom(rooms, room, now);
        for (const [key, until] of cancelledEntries) if (now >= until) cancelledEntries.delete(key);
        for (const [ip, client] of clients) {
            if (now >= client.until) clients.delete(ip);
        }
    }

    function limit(ip, route) {
        let client = clients.get(ip);
        const now = clock();
        if (!client || now >= client.until) {
            check(clients.size < 10000 || client, 429, "服务器繁忙");
            client = { until: now + minute, total: 0, create: 0, join: 0, write: 0 };
            clients.set(ip, client);
        }
        const allowed = ++client.total <= 1800 &&
            (route !== "/create-room" || ++client.create <= 10) &&
            (route !== "/join-room" || ++client.join <= 30) &&
            (!routes.has(route) || ++client.write <= 240);
        check(allowed, 429, "请求频繁，请稍后再试");
    }

    async function respond(req, res) {
        const url = new URL(req.url, "http://localhost");
        const route = url.pathname;
        const ip = proxy ? req.headers["x-real-ip"] : req.socket.remoteAddress;
        check(typeof ip === "string" && isIP(ip));
        limit(ip, route);
        const host = req.headers.host;
        const validHost = origin ? host === new URL(origin).host :
            /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
        check(validHost, 403, "站点地址错误");
        check(!req.headers.origin || req.headers.origin === (origin || "http://" + host),
            403, "禁止跨域请求");
        check(!req.headers["content-length"] || Number(req.headers["content-length"]) <= 8192, 413, "请求过大");
        if (req.method === "GET") {
            check(!req.headers["transfer-encoding"] && !Number(req.headers["content-length"]));
            const file = assets.get(route);
            if (file) {
                res.setHeader("Content-Type", mime[path.extname(file)] || "application/octet-stream");
                const immutableModel = modelVersions.has(route) && url.search === modelVersions.get(route);
                const versionedRuntime = route.startsWith("/az_web/runtime/ort") &&
                    url.search === "?v=1.23.2";
                res.setHeader("Cache-Control", immutableModel || versionedRuntime
                    ? "public, max-age=31536000, immutable" : "no-cache");
                res.setHeader("Content-Length", (await fs.promises.stat(file)).size);
                await pipeline(fs.createReadStream(file), res);
                return;
            }
            if (route === "/health") return json(res, 200, { ok: true });
            check(route === "/room-state", 404, "接口不存在");
            return json(res, 200, handleGame(rooms, cancelledEntries, route, { code: url.searchParams.get("room") },
                req.headers.authorization, clock()));
        }
        check(req.method === "POST" && routes.has(route), 404, "接口不存在");
        const body = await readBody(req);
        json(res, 200, handleGame(rooms, cancelledEntries, route, body, req.headers.authorization, clock()));
    }

    const server = http.createServer({
        headersTimeout: 10000, requestTimeout: 15000, connectionsCheckingInterval: 5000,
        keepAliveTimeout: 5000, maxHeaderSize: 8192
    }, (req, res) => {
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Content-Security-Policy", "frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
        respond(req, res).catch(error => {
            if (res.destroyed || res.headersSent) return res.destroy();
            if (!req.readableEnded) res.setHeader("Connection", "close");
            if (error instanceof RequestError) json(res, error.status, { error: error.message });
            else if (error.code === "ERR_INVALID_URL") json(res, 400, { error: "地址错误" });
            else {
                console.error("Request failed", error.code || error.name);
                json(res, 500, { error: "服务器内部错误" });
            }
        });
    });
    server.maxConnections = 1024;
    const timer = setInterval(cleanup, minute).unref();
    server.on("close", () => clearInterval(timer));
    return { server, cleanup };
}

module.exports = { createServer, publicFiles: [...new Set(assets.values())] };
if (require.main === module) {
    const port = Number(process.env.PORT || DEFAULT_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT 无效");
    const { server } = createServer({ proxy: process.env.TRUST_PROXY === "1" });
    server.listen(port, "127.0.0.1", () => console.log("在线对战服务器已启动 http://127.0.0.1:" + port));
}
