const { BOARD_SIZES, DEFAULT_BOARD_SIZE, THRESHOLD, isLegalMove, replayMoves } = globalThis.ZoneLockRules;

// ==================== 常量 ====================
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const NEIGHBOR_DIRECTIONS = [
    [-1, -1],
    [-1, 0],
    [-1, 1],
    [0, -1],
    [0, 1],
    [1, -1],
    [1, 0],
    [1, 1]
];

const AI_DELAY_MS = 300;

const WEIGHT_MOBILITY = 2.0;
const WEIGHT_CENTER = 0.8;
const WEIGHT_GROUP = 0.5;

const PLAYER_BLACK = 1;
const PLAYER_WHITE = 2;
const PLAYER_NAMES = {
    [PLAYER_BLACK]: "黑棋",
    [PLAYER_WHITE]: "白棋"
};

const DIFFICULTY_EASY = "easy";
const DIFFICULTY_MEDIUM = "medium";
const DIFFICULTY_ALPHAZERO = "alphazero";

const ROOM_CODE_LENGTH = 6;
const ONLINE_SESSION_KEY = "zoneLockOnlineSession";
const ONLINE_LEAVES_KEY = "zoneLockPendingLeaves";

// ==================== DOM 元素引用 ====================
const boardDiv = document.getElementById("board");
const columnLabelsDiv = document.getElementById("columnLabels");
const rowLabelsDiv = document.getElementById("rowLabels");
const turnText = document.getElementById("turnText");
const alphaZeroStatus = document.getElementById("alphaZeroStatus");
const alphaZeroRetry = document.getElementById("alphaZeroRetry");
const moveCountText = document.getElementById("moveCountText");
const evaluationText = document.getElementById("evaluationText");
const historyList = document.getElementById("historyList");
const overlay = document.getElementById("overlay");
const resultText = document.getElementById("resultText");

const boardSizeSelect = document.getElementById("boardSize");
const gameModeSelect = document.getElementById("gameMode");
const playerColorSelect = document.getElementById("playerColorSelect");
const aiDifficultySelect = document.getElementById("aiDifficulty");
const aiDifficultyLabel = document.getElementById("aiDifficultyLabel");
const restartBtn = document.getElementById("restartBtn");
const undoBtn = document.getElementById("undoBtn");
const playAgainBtn = document.getElementById("playAgainBtn");
const exportResultBtn = document.getElementById("exportResultBtn");
const themeToggle = document.getElementById("themeToggle");

const exportBtn = document.getElementById("exportBtn");
const importBtn = document.getElementById("importBtn");
const importFile = document.getElementById("importFile");
const replayPanel = document.getElementById("replayPanel");
const replayFirstBtn = document.getElementById("replayFirst");
const replayPrevBtn = document.getElementById("replayPrev");
const replayPlayPauseBtn = document.getElementById("replayPlayPause");
const replayNextBtn = document.getElementById("replayNext");
const replayLastBtn = document.getElementById("replayLast");
const replaySpeedSelect = document.getElementById("replaySpeedSelect");
const resumeGameBtn = document.getElementById("resumeGameBtn");

const onlinePanel = document.getElementById("onlinePanel");
const createRoomBtn = document.getElementById("createRoomBtn");
const joinRoomBtn = document.getElementById("joinRoomBtn");
const roomCodeInput = document.getElementById("roomCodeInput");

const onlineStatus = document.getElementById("onlineStatus");
const roomCodeDisplay = document.getElementById("roomCodeDisplay");
const chooseBlackBtn = document.getElementById("chooseBlackBtn");
const chooseWhiteBtn = document.getElementById("chooseWhiteBtn");
const colorStatus = document.getElementById("colorStatus");
const leaveRoomBtn = document.getElementById("leaveRoomBtn");
const cancelProposalBtn = document.getElementById("cancelProposalBtn");
const confirmModal = document.getElementById("confirmModal");
const confirmTitle = document.getElementById("confirmTitle");
const confirmMessage = document.getElementById("confirmMessage");
const confirmCancelBtn = document.getElementById("confirmCancelBtn");
const confirmOkBtn = document.getElementById("confirmOkBtn");

// ==================== 游戏状态 ====================
let boardSize = DEFAULT_BOARD_SIZE;
let board = [];
let currentPlayer = PLAYER_BLACK;
let gameOver = false;
let moveHistory = [];
let userColor = PLAYER_BLACK;
let aiColor = PLAYER_WHITE;
let aiThinking = false;
let aiTimer = null;
let aiModel = null;
let aiLoadError = null;
let aiGameId = createAiGameId();
let aiRequestId = 0;
let previousBoardSize = boardSizeSelect.value;
let previousGameMode = gameModeSelect.value;
let previousAiDifficulty = aiDifficultySelect.value;

let isUpdatingBoardSize = false;
let isUpdatingGameMode = false;
let isUpdatingAiDifficulty = false;

let isReplayMode = false;
let replayIndex = 0;
let isReplayPlaying = false;
let replayTimer = null;

let lastPlacedPosition = null;

let isOnlineMode = false;
let onlineColor = null;
let onlinePhase = "waiting";
let onlineRoomCode = null;
let onlinePlayerId = null;
let onlinePollingTimer = null;
let isOnlineMyTurn = false;
let onlineToken = null;
let pollingToken = null;
let onlineSyncPending = false;
let onlineState = null;
let onlineMutation = null;
let onlineEntry = null;
let onlineEntryTimer = null;
let retryPollAt = 0;
let pollFailures = 0;
let activeConfirm = null;
let activeProposalPrompt = null;
let pendingLeaves = [];
let pendingLeaveTimer = null;
let processingLeaves = false;

// ==================== 事件监听 ====================
restartBtn.addEventListener("click", () => {
    if (isOnlineMode) {
        if (!onlineRoomCode || !onlinePlayerId) {
            alert("请先创建或加入房间");
            return;
        }

        const incoming = onlineState?.proposal;
        const message = incoming && ["restart", "rematch"].includes(incoming.kind) && incoming.by !== onlinePlayerId
            ? "对方提议重新开始，是否同意？"
            : "在线对战中重新开始需要双方确认。\n你提议重新开始当前棋局，是否发送请求？";
        if (confirm(message)) {
            sendRestartRequest();
        }
        return;
    }

    const message = "重新开始游戏将清空当前棋局，是否继续？";
    if (confirm(message)) {
        if (gameModeSelect.value === "ai") {
            playerColorSelect.value = String(PLAYER_BLACK);
        }
        initializeGame();
    }
});

boardSizeSelect.addEventListener("change", () => {
    if (isUpdatingBoardSize) return;

    if (isOnlineMode && onlineRoomCode) {
        const newSize = Number(boardSizeSelect.value);
        boardSizeSelect.value = String(boardSize);
        if (newSize === boardSize || onlineSyncPending || onlineMutation) return;
        const message = `在线对战中修改棋盘大小需要双方确认。\n你提议将棋盘大小改为 ${newSize}×${newSize}，是否发送请求？`;
        if (confirm(message)) {
            sendChangeBoardSizeRequest(newSize);
        } else {
            isUpdatingBoardSize = true;
            boardSizeSelect.value = previousBoardSize;
            isUpdatingBoardSize = false;
        }
        return;
    }
    if (isOnlineMode && onlineEntry) {
        boardSizeSelect.value = previousBoardSize;
        return;
    }

    const message = "修改棋盘大小将重新开始游戏，是否继续？";
    if (confirm(message)) {
        if (gameModeSelect.value === "ai") {
            playerColorSelect.value = String(PLAYER_BLACK);
        }
        previousBoardSize = boardSizeSelect.value;
        initializeGame();
    } else {
        isUpdatingBoardSize = true;
        boardSizeSelect.value = previousBoardSize;
        isUpdatingBoardSize = false;
    }
});

gameModeSelect.addEventListener("change", () => {
    if (isUpdatingGameMode) return;
    const message = "切换游戏模式将重新开始游戏，是否继续？";
    if (confirm(message)) {
        if (gameModeSelect.value === "ai") {
            playerColorSelect.value = String(PLAYER_BLACK);
        }
        previousGameMode = gameModeSelect.value;
        initializeGame();
    } else {
        isUpdatingGameMode = true;
        gameModeSelect.value = previousGameMode;
        isUpdatingGameMode = false;
        updateModeSpecificUI();
    }
});

aiDifficultySelect.addEventListener("change", () => {
    if (isUpdatingAiDifficulty) return;
    const message = "切换 AI 难度将改变后续 AI 的落子策略，是否继续？";
    if (confirm(message)) {
        previousAiDifficulty = aiDifficultySelect.value;
        resetAiSession();
        saveGameState();
        updateTurnText();
        triggerAiIfNeeded();
    } else {
        isUpdatingAiDifficulty = true;
        aiDifficultySelect.value = previousAiDifficulty;
        isUpdatingAiDifficulty = false;
    }
});

undoBtn.addEventListener("click", () => {
    if (isOnlineMode) {
        if (!onlineRoomCode || !onlinePlayerId) {
            alert("请先创建或加入房间");
            return;
        }

        if (moveHistory.length === 0) {
            alert("没有可悔的棋子");
            return;
        }

        const lastMove = moveHistory[moveHistory.length - 1];
        if (lastMove.player !== onlineColor) {
            alert("只有最后落子的一方可以发起悔棋");
            return;
        }

        const message = "在线对战中悔棋需要双方确认。\n你提议悔掉上一步，是否发送请求？";
        if (confirm(message)) {
            sendUndoRequest();
        }
        return;
    }

    undoMove();
});

playAgainBtn.addEventListener("click", () => {
    if (isOnlineMode) {
        sendRematchRequest();
        return;
    }

    overlay.classList.add("hidden");
    if (gameModeSelect.value === "ai") {
        playerColorSelect.value = String(PLAYER_BLACK);
    }
    initializeGame();
});

document.getElementById("closeResultBtn").addEventListener("click", () => {
    overlay.classList.add("hidden");
});
// Move the same rules content between the desktop panel and the narrow-screen dialog.
const rulesDialog = document.getElementById("rulesDialog");
const rulesContent = document.getElementById("rulesContent");
const rulesDialogBody = document.getElementById("rulesDialogBody");
const infoPanel = document.getElementById("infoPanel");

document.getElementById("rulesBtn").addEventListener("click", () => {
    if (rulesDialog.open) return;
    rulesDialogBody.appendChild(rulesContent);
    rulesDialog.showModal();
    rulesDialogBody.scrollTop = 0;
});
document.getElementById("closeRulesBtn").addEventListener("click", () => {
    rulesDialog.close();
});
rulesDialog.addEventListener("close", () => {
    if (!rulesDialog.open) infoPanel.appendChild(rulesContent);
});
// The native dialog also closes with Escape and prevents interaction behind it.
if (typeof matchMedia === "function") {
    matchMedia("(max-width: 900px)").addEventListener("change", (event) => {
        if (!event.matches && rulesDialog.open) rulesDialog.close();
    });
}

exportResultBtn.addEventListener("click", exportRecord);
themeToggle.addEventListener("click", toggleTheme);

exportBtn.addEventListener("click", exportRecord);
importBtn.addEventListener("click", () => {
    if (isOnlineMode) {
        alert("在线对战模式下不能导入棋谱");
        return;
    }
    importFile.click();
});
importFile.addEventListener("change", importRecord);

replayFirstBtn.addEventListener("click", replayFirst);
replayPrevBtn.addEventListener("click", replayPrev);
replayPlayPauseBtn.addEventListener("click", toggleReplayPlay);
replayNextBtn.addEventListener("click", replayNext);
replayLastBtn.addEventListener("click", replayLast);
replaySpeedSelect.addEventListener("change", handleReplaySpeedChange);
resumeGameBtn.addEventListener("click", resumeGameFromReplay);

createRoomBtn.addEventListener("click", createRoom);
roomCodeDisplay.addEventListener("click", async () => {
    const rawText = roomCodeDisplay.textContent || "";
    const match = rawText.match(/[A-Z0-9]{6}/);
    if (match) {
        const code = match[0];
        try {
            await navigator.clipboard.writeText(code);
            const originalText = roomCodeDisplay.textContent;
            roomCodeDisplay.textContent = "✅ 已复制！";
            setTimeout(() => {
                roomCodeDisplay.textContent = originalText;
            }, 1500);
        } catch (err) {
            // 降级方案：使用 input 临时复制
            const input = document.createElement("input");
            input.value = code;
            document.body.appendChild(input);
            input.select();
            document.execCommand("copy");
            document.body.removeChild(input);
            alert("房间号已复制到剪贴板");
        }
    }
});
joinRoomBtn.addEventListener("click", joinRoom);
playerColorSelect.addEventListener("change", () => {
    if (gameModeSelect.value !== "ai") {
        playerColorSelect.value = userColor;
        return;
    }
    const newColor = Number(playerColorSelect.value);
    if (newColor === userColor) return;
    const message = "对局进行中切换执子颜色将重新开始游戏，是否继续？";
    if (moveHistory.length > 0 && !gameOver && !confirm(message)) {
        playerColorSelect.value = String(userColor);
        return;
    }
    initializeGame();
});
leaveRoomBtn.addEventListener("click", async () => {
    if (isOnlineMode && (onlineRoomCode || onlineEntry)) {
        const result = await showConfirmDialog("确定要离开当前房间吗？");
        if (result === "confirm") {
            leaveRoom();
        }
    } else {
        leaveRoom();
    }
});
cancelProposalBtn.addEventListener("click", () => {
    const proposal = onlineState?.proposal;
    if (proposal?.by === onlinePlayerId) respondToProposal(proposal, "cancel");
});
roomCodeInput.addEventListener("input", () => {
    roomCodeInput.value = roomCodeInput.value.toUpperCase();
});
// ==================== 游戏初始化与重置 ====================
function initializeGame() {
    stopAiTimer();
    resetAiSession();
    stopReplayTimer();
    exitReplayMode();

    moveHistory = [];
    gameOver = false;
    aiThinking = false;
    currentPlayer = PLAYER_BLACK;
    boardSize = Number(boardSizeSelect.value);
    lastPlacedPosition = null;
    isOnlineMyTurn = false;

    previousBoardSize = boardSizeSelect.value;
    previousGameMode = gameModeSelect.value;
    previousAiDifficulty = aiDifficultySelect.value;

    board = createEmptyBoard(boardSize);

    if (gameModeSelect.value === "ai") {
        userColor = playerColorSelect ? Number(playerColorSelect.value) : PLAYER_BLACK;
        aiColor = getOpponent(userColor);
    } else {
        userColor = PLAYER_BLACK;
        aiColor = PLAYER_WHITE;
    }

    updateModeSpecificUI();
    renderBoard();
    prepareAlphaZeroIfNeeded();
    updateTurnText();
    updateEvaluation();
    updateHistoryList();
    updateReplayControls();
    overlay.classList.add("hidden");
    saveGameState();

    if (gameModeSelect.value === "ai" && userColor === PLAYER_WHITE) {
        if (aiDifficultySelect.value === DIFFICULTY_ALPHAZERO) triggerAiIfNeeded();
        else setTimeout(triggerAiIfNeeded, AI_DELAY_MS);
    }
}

function resetToIdleState() {
    resetAiSession();
    board = createEmptyBoard(boardSize);
    moveHistory = [];
    currentPlayer = PLAYER_BLACK;
    gameOver = false;
    lastPlacedPosition = null;
    stopAiTimer();
    if (isReplayMode) {
        exitReplayMode();
    }
    overlay.classList.add("hidden");
    renderBoard();
    updateTurnText();
    updateEvaluation();
    updateHistoryList();
    clearSavedGameState();
}

function createEmptyBoard(size) {
    const newBoard = [];
    for (let row = 0; row < size; row++) {
        newBoard[row] = [];
        for (let col = 0; col < size; col++) {
            newBoard[row][col] = 0;
        }
    }
    return newBoard;
}

function saveGameState() {
    // 在线棋局以服务端为准，不将其棋谱或身份混入本地对局存档。
    if (isOnlineMode) return;
    const state = {
        version: "1.0",
        boardSize: boardSize,
        moves: moveHistory.map((move) => ({ ...move })),
        currentPlayer: currentPlayer,
        gameOver: gameOver,
        gameMode: gameModeSelect.value,
        aiDifficulty: aiDifficultySelect.value,
        userColor
    };

    try {
        localStorage.setItem("boardGameState", JSON.stringify(state));
    } catch (error) {
        // localStorage 不可用时不影响游戏
    }
}

function loadGameState() {
    try {
        const saved = localStorage.getItem("boardGameState");
        if (!saved) return false;

        const state = JSON.parse(saved);
        if (!validateRecord(state)) return false;
        if (state.gameMode === "online") {
            // 旧版仅保存棋谱而没有保存席位，不能当作在线棋局恢复。
            clearSavedGameState();
            gameModeSelect.value = "online";
            return false;
        }
        const position = replayMoves(state.boardSize, state.moves);

        boardSize = state.boardSize;
        boardSizeSelect.value = String(boardSize);
        moveHistory = state.moves.map((move) => ({ ...move }));
        currentPlayer = position.currentPlayer;
        gameOver = position.gameOver;
        gameModeSelect.value = state.gameMode || "pvp";
        const savedDifficulty = state.aiDifficulty === "alphazero-128" ? DIFFICULTY_ALPHAZERO : state.aiDifficulty;
        const availableDifficulties = [DIFFICULTY_EASY, DIFFICULTY_MEDIUM, DIFFICULTY_ALPHAZERO];
        aiDifficultySelect.value = availableDifficulties.includes(savedDifficulty) ? savedDifficulty : DIFFICULTY_MEDIUM;
        userColor = state.userColor === PLAYER_WHITE ? PLAYER_WHITE : PLAYER_BLACK;
        aiColor = getOpponent(userColor);
        playerColorSelect.value = String(userColor);

        // 同步 previous 值，确保后续取消操作能正确恢复
        previousBoardSize = boardSizeSelect.value;
        previousGameMode = gameModeSelect.value;
        previousAiDifficulty = aiDifficultySelect.value;

        board = position.board;

        renderBoard();
        updateTurnText();
        updateEvaluation();
        updateHistoryList();
        updateModeSpecificUI();
        updateReplayControls();

        if (gameOver) showGameResult(position.winner);
        else triggerAiIfNeeded();

        return true;
    } catch (error) {
        return false;
    }
}

function clearSavedGameState() {
    try {
        localStorage.removeItem("boardGameState");
    } catch (error) {
        // ignore
    }
}

function updateModeSpecificUI() {
    const mode = gameModeSelect.value;
    isOnlineMode = mode === "online";

    const isAiMode = mode === "ai";
    aiDifficultySelect.disabled = !isAiMode;
    aiDifficultyLabel.classList.toggle("disabled", !isAiMode);
    playerColorSelect.disabled = !isAiMode;

    const playerColorDiv = document.getElementById("playerColorSelection");
    if (playerColorDiv) {
        playerColorDiv.style.display = isAiMode ? "" : "none";
    }

    if (isOnlineMode) {
        onlinePanel.classList.remove("hidden");
        importBtn.disabled = true;
        importBtn.title = "在线对战模式下不能导入棋谱";
        if (!onlineToken && !onlineEntry) updateOnlinePanel("idle");
    } else {
        onlinePanel.classList.add("hidden");
        if (onlineRoomCode || onlineEntry) {
            leaveRoom();
        }
        importBtn.disabled = false;
        importBtn.title = "";
    }
}

function applyTheme(theme) {
    if (theme === "dark") {
        document.body.classList.add("dark");
        themeToggle.textContent = "☀";
    } else {
        document.body.classList.remove("dark");
        themeToggle.textContent = "🌙";
    }
}

function toggleTheme() {
    const isDark = document.body.classList.contains("dark");
    const newTheme = isDark ? "light" : "dark";
    applyTheme(newTheme);
    localStorage.setItem("boardGameTheme", newTheme);
}

function loadSavedTheme() {
    const savedTheme = localStorage.getItem("boardGameTheme") || "light";
    applyTheme(savedTheme);
}

// ==================== 棋盘渲染 ====================
// Choose the widest layout that fits the preferred board without shrinking it.
function selectPageLayout(availableWidth, boardWidth, sideWidth, infoWidth, gap, showRules) {
    const playWidth = boardWidth + sideWidth + gap;
    if (showRules && availableWidth >= Math.ceil(playWidth + infoWidth + gap)) return "three";
    if (availableWidth >= Math.ceil(playWidth)) return "two";
    return "one";
}

function updatePageLayout() {
    const mainArea = document.getElementById("mainArea");
    const boardContainer = document.getElementById("boardContainer");
    const style = getComputedStyle(mainArea);
    const layout = selectPageLayout(
        document.body.getBoundingClientRect().width,
        boardContainer.getBoundingClientRect().width,
        parseFloat(style.getPropertyValue("--side-width")),
        parseFloat(style.getPropertyValue("--info-width")),
        parseFloat(style.columnGap),
        getComputedStyle(infoPanel).display !== "none"
    );
    if (mainArea.dataset.layout !== layout) mainArea.dataset.layout = layout;
}

function renderBoard(animateAutoFill = false) {
    document.documentElement.style.setProperty("--board-size", boardSize);

    boardDiv.innerHTML = "";
    columnLabelsDiv.innerHTML = "";
    rowLabelsDiv.innerHTML = "";

    renderColumnLabels();
    renderRowLabels();

    const playedMoves = isReplayMode ? moveHistory.slice(0, replayIndex) : moveHistory;
    const playedCells = new Set(playedMoves.map(({ row, col }) => row * boardSize + col));
    for (let row = 0; row < boardSize; row++) {
        for (let col = 0; col < boardSize; col++) {
            const autoFilled = gameOver && !playedCells.has(row * boardSize + col);
            const cell = createCell(row, col, autoFilled, animateAutoFill);
            boardDiv.appendChild(cell);
        }
    }
    lastPlacedPosition = null;
}

function renderColumnLabels() {
    for (let col = 0; col < boardSize; col++) {
        const label = document.createElement("div");
        label.classList.add("coord-label");
        label.textContent = LETTERS[col];
        columnLabelsDiv.appendChild(label);
    }
}

function renderRowLabels() {
    for (let row = 0; row < boardSize; row++) {
        const label = document.createElement("div");
        label.classList.add("coord-label");
        label.textContent = row + 1;
        rowLabelsDiv.appendChild(label);
    }
}

function getDisplayPlayerForBoard() {
    if (isOnlineMode) {
        return onlinePhase === "playing" ? onlineColor : null;
    }
    return currentPlayer;
}

function createCell(row, col, autoFilled, animateAutoFill) {
    const cell = document.createElement("div");
    cell.classList.add("cell");

    const displayPlayer = getDisplayPlayerForBoard();
    const isLegalMove = !gameOver && displayPlayer !== null && isLegal(row, col, displayPlayer);
    if (isLegalMove) {
        cell.classList.add("legal-move");
        addHoverPreview(cell, displayPlayer);
    }

    cell.addEventListener("click", () => {
        if (gameModeSelect.value === "ai" && currentPlayer === aiColor) return;
        handleMove(row, col);
    });

    const pieceOwner = board[row][col];
    if (pieceOwner !== 0) {
        const piece = createPiece(pieceOwner, row, col);
        if (autoFilled) {
            piece.classList.add("piece-auto-filled");
            if (animateAutoFill) piece.classList.add("piece-placed");
            piece.title = "终局自动补齐";
        }
        cell.appendChild(piece);
    }

    return cell;
}

function addHoverPreview(cell, displayPlayer) {
    if (!displayPlayer) return;

    const previewClass = displayPlayer === PLAYER_BLACK ? "preview-black" : "preview-white";

    cell.addEventListener("mouseenter", () => {
        cell.classList.add(previewClass);
    });

    cell.addEventListener("mouseleave", () => {
        cell.classList.remove(previewClass);
    });
}

function createPiece(player, row, col) {
    const piece = document.createElement("div");
    piece.classList.add("piece");
    piece.classList.add(player === PLAYER_BLACK ? "piece-black" : "piece-white");

    if (lastPlacedPosition && lastPlacedPosition.row === row && lastPlacedPosition.col === col) {
        piece.classList.add("piece-placed");
    }

    return piece;
}

// ==================== 核心游戏逻辑 ====================
function handleMove(row, col) {
    if (aiThinking || gameOver || (isOnlineMode && (onlineSyncPending || onlineMutation))) return;

    if (isOnlineMode && onlinePhase === "color_selection") {
        alert("请先选择棋子颜色！");
        return;
    }

    const actingPlayer = isOnlineMode ? onlineColor : currentPlayer;
    if (!actingPlayer || !isLegal(row, col, actingPlayer)) {
        return;
    }

    if (isOnlineMode) {
        if (!isOnlineMyTurn) {
            alert("请等待对手落子！");
            return;
        }
        sendOnlineMove(row, col);
        return;
    }

    placePiece(row, col, currentPlayer);
    currentPlayer = getOpponent(currentPlayer);
    const winner = checkGameEnd();

    renderBoard(gameOver);
    if (gameOver) showGameResult(winner, true);
    updateTurnText();
    updateEvaluation();
    updateHistoryList();

    triggerAiIfNeeded();
    saveGameState();
}

function placePiece(row, col, player) {
    moveHistory.push({ row, col, player });
    board[row][col] = player;
    lastPlacedPosition = { row, col };
}

function getOpponent(player) {
    return player === PLAYER_BLACK ? PLAYER_WHITE : PLAYER_BLACK;
}

function isLegal(row, col, player) {
    return isLegalMove(board, row, col, player);
}

function isInsideBoard(row, col) {
    return row >= 0 && row < boardSize && col >= 0 && col < boardSize;
}

function countLegalMoves(player) {
    let count = 0;
    for (let row = 0; row < boardSize; row++) {
        for (let col = 0; col < boardSize; col++) {
            if (isLegal(row, col, player)) {
                count++;
            }
        }
    }
    return count;
}

function getLegalMoves(player) {
    const moves = [];
    for (let row = 0; row < boardSize; row++) {
        for (let col = 0; col < boardSize; col++) {
            if (isLegal(row, col, player)) {
                moves.push({ row, col });
            }
        }
    }
    return moves;
}

function checkGameEnd() {
    const position = replayMoves(boardSize, moveHistory);
    if (!position.gameOver) return null;
    board = position.board;
    gameOver = true;
    return position.winner;
}

function showGameResult(winner, waitForAutoFill = false) {
    const text = winner === 0 ? "平局！" : `${PLAYER_NAMES[winner]}获胜！`;
    turnText.textContent = `游戏结束：${text}`;
    resultText.textContent = text;

    const piece = waitForAutoFill && boardDiv.querySelector(".piece-auto-filled.piece-placed");
    const animation = piece && piece.getAnimations?.().find(item => item.animationName === "placePiece");
    if (!animation) {
        overlay.classList.remove("hidden");
        return;
    }

    // 补子同时播放落子动画，等待其中一颗即可。
    const reveal = () => {
        if (gameOver && piece.isConnected) overlay.classList.remove("hidden");
    };
    animation.finished.then(reveal, reveal);
}

function triggerAiIfNeeded() {
    prepareAlphaZeroIfNeeded();
    if (gameOver || isReplayMode || aiThinking || gameModeSelect.value !== "ai" || currentPlayer !== aiColor) {
        return;
    }
    aiThinking = true;
    const delay = aiDifficultySelect.value === DIFFICULTY_ALPHAZERO ? 0 : AI_DELAY_MS;
    aiTimer = setTimeout(makeAiMove, delay);
}

function stopAiTimer() {
    if (aiTimer) {
        clearTimeout(aiTimer);
        aiTimer = null;
    }
}

// ==================== 悔棋 ====================
function undoMove() {
    if (isReplayMode || moveHistory.length === 0) return;
    resetAiSession();

    const movesToUndo = gameModeSelect.value === "ai" && currentPlayer === userColor ? 2 : 1;
    moveHistory.splice(-movesToUndo);
    const position = replayMoves(boardSize, moveHistory);
    board = position.board;
    currentPlayer = position.currentPlayer;
    gameOver = position.gameOver;
    overlay.classList.add("hidden");
    renderBoard();
    updateTurnText();
    updateEvaluation();
    updateHistoryList();
    saveGameState();
    triggerAiIfNeeded();
}

// ==================== UI 更新 ====================
function updateAlphaZeroStatus() {
    const isAlphaZero = gameModeSelect.value === "ai" && aiDifficultySelect.value === DIFFICULTY_ALPHAZERO;
    const hasModel = isAlphaZero && aiModel?.size === boardSize;
    const failed = isAlphaZero && aiLoadError;
    alphaZeroStatus.hidden = !hasModel && !failed;
    alphaZeroRetry.hidden = !isAlphaZero || gameOver || isReplayMode || !(failed || (hasModel && aiModel.stalled));
    if (alphaZeroStatus.hidden) return;
    const status = failed ? `AlphaZero 加载失败：${aiLoadError.message}` : aiModel.ready
        ? "AlphaZero 模型已就绪" : aiModel.stalled
            ? `${aiModel.status || "正在加载 AlphaZero…"}（等待较久，可检查网络或重试）`
            : aiModel.status || "正在加载 AlphaZero…";
    if (alphaZeroStatus.textContent !== status) alphaZeroStatus.textContent = status;
}

function updateTurnText() {
    const isAlphaZero = gameModeSelect.value === "ai" && aiDifficultySelect.value === DIFFICULTY_ALPHAZERO;
    updateAlphaZeroStatus();
    if (isOnlineMode && onlineSyncPending) {
        turnText.textContent = "在线对战：正在连接房间...";
        moveCountText.textContent = "";
        return;
    }
    if (isReplayMode || gameOver) {
        // 终局保留结束提示，但仍根据自动补齐后的棋盘更新可下点数量。
        if (isReplayMode) turnText.textContent = `回放中：第 ${replayIndex} / ${moveHistory.length} 步`;
        const blackMoves = countLegalMoves(PLAYER_BLACK);
        const whiteMoves = countLegalMoves(PLAYER_WHITE);
        moveCountText.textContent = `黑棋可下：${blackMoves}    |    白棋可下：${whiteMoves}`;
        return;
    }

    if (isOnlineMode) {
        if (onlinePhase === "color_selection") {
            // 两人已在房间内，但尚未选择颜色
            turnText.textContent = "在线对战：已进入房间";
            moveCountText.textContent = "";
            return;
        }
        if (onlineColor === null) {
            // 如果已有房间号，说明是房主等待对手；否则是未加入状态
            if (onlineRoomCode) {
                turnText.textContent = "在线对战：等待对手加入...";
            } else {
                turnText.textContent = "在线对战：请创建房间或加入房间";
            }
            moveCountText.textContent = "";
            return;
        }

        const colorText = onlineColor === PLAYER_BLACK ? "黑棋" : "白棋";
        const playerSymbol = onlineColor === PLAYER_BLACK ? "⚫" : "⚪";
        const blackMoves = countLegalMoves(PLAYER_BLACK);
        const whiteMoves = countLegalMoves(PLAYER_WHITE);
        turnText.textContent = `你是 ${playerSymbol} ${colorText}｜${isOnlineMyTurn ? "轮到你了" : "等待对手落子"}`;
        moveCountText.textContent = `黑棋可下：${blackMoves}    |    白棋可下：${whiteMoves}`;
        return;
    } else if (gameModeSelect.value === "ai") {
        const playerSymbol = currentPlayer === PLAYER_BLACK ? "⚫" : "⚪";
        const isMyTurn = currentPlayer === userColor;
        const aiTurnInfo = isAlphaZero && aiModel?.ready !== true ? "AI 回合" : "AI 思考中...";
        const turnInfo = isMyTurn ? "你的回合" : aiTurnInfo;
        const colorName = currentPlayer === PLAYER_BLACK ? "黑棋" : "白棋";
        turnText.textContent = `当前玩家：${playerSymbol} ${colorName} | ${turnInfo}`;
        const blackMoves = countLegalMoves(PLAYER_BLACK);
        const whiteMoves = countLegalMoves(PLAYER_WHITE);
        moveCountText.textContent = `黑棋可下：${blackMoves}    |    白棋可下：${whiteMoves}`;
        return;
    }

    const playerSymbol = currentPlayer === PLAYER_BLACK ? "⚫" : "⚪";
    const blackMoves = countLegalMoves(PLAYER_BLACK);
    const whiteMoves = countLegalMoves(PLAYER_WHITE);

    turnText.textContent = `当前玩家：${playerSymbol} ${PLAYER_NAMES[currentPlayer]}`;
    moveCountText.textContent = `黑棋可下：${blackMoves}    |    白棋可下：${whiteMoves}`;
}

function updateEvaluation(isTerminal = gameOver) {
    let difference = 0;
    for (const row of board) {
        for (const player of row) {
            if (player === PLAYER_BLACK) difference++;
            if (player === PLAYER_WHITE) difference--;
        }
    }

    if (!isTerminal) {
        difference += countLegalMoves(PLAYER_BLACK) - countLegalMoves(PLAYER_WHITE);
    }
    const margin = difference > 0 ? `黑 +${difference}` : difference < 0 ? `白 +${-difference}` : "0";
    if (isTerminal) {
        const result = difference > THRESHOLD ? "黑胜" : difference < THRESHOLD ? "白胜" : "和棋";
        evaluationText.textContent = `实际子差：${margin}（${result}）`;
    } else {
        evaluationText.textContent = `估算子差：${margin}（和棋线 黑 +${THRESHOLD}）`;
    }
}

function updateHistoryList() {
    historyList.innerHTML = "";

    moveHistory.forEach((move, index) => {
        const listItem = document.createElement("li");
        const playerName = move.player === PLAYER_BLACK ? "黑" : "白";
        const coordinate = LETTERS[move.col] + (move.row + 1);
        listItem.textContent = `${playerName} ${coordinate}`;

        if (isReplayMode && index === replayIndex - 1) {
            listItem.classList.add("current-replay-move");
        }

        historyList.appendChild(listItem);
    });

    if (isReplayMode && replayIndex > 0) {
        const currentItem = historyList.children[replayIndex - 1];
        if (currentItem) {
            currentItem.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
    } else {
        historyList.scrollTo({
            top: historyList.scrollHeight,
            behavior: "smooth"
        });
    }
}

// ==================== AI ====================
function createAiGameId() {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
        return globalThis.crypto.randomUUID();
    }
    return `ai-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function resetAiSession() {
    aiGameId = createAiGameId();
    aiLoadError = null;
    stopAiTimer();
    aiThinking = false;
    if (aiModel && (gameModeSelect.value !== "ai"
        || aiDifficultySelect.value !== DIFFICULTY_ALPHAZERO
        || aiModel.size !== Number(boardSizeSelect.value)
        || (aiModel.ready && aiModel.cancel))) {
        disposeAiModel();
    }
}

function disposeAiModel() {
    const model = aiModel;
    aiModel = null;
    alphaZeroStatus.hidden = true;
    alphaZeroRetry.hidden = true;
    model.cancel?.();
    model.worker.terminate();
}

function prepareAlphaZeroIfNeeded() {
    if (gameOver || isReplayMode || gameModeSelect.value !== "ai"
        || aiDifficultySelect.value !== DIFFICULTY_ALPHAZERO || aiLoadError || aiModel?.size === boardSize) return;
    prepareAlphaZero().catch(() => {});
}

async function prepareAlphaZero() {
    if (aiLoadError) throw aiLoadError;
    if (aiModel?.size === boardSize) return aiModel.loading;
    if (aiModel) disposeAiModel();
    let worker;
    try {
        worker = new Worker("./az_web/worker.mjs?v=pages-1", { type: "module" });
    } catch (error) {
        aiLoadError = error;
        updateAlphaZeroStatus();
        throw error;
    }
    const model = { size: boardSize, ready: false, worker };
    aiModel = model;
    model.loading = sendAiWorkerRequest(model, { type: "prepare", boardSize }).then(() => {
        if (aiModel !== model) return;
        model.ready = true;
        model.stalled = false;
        updateTurnText();
    }).catch(error => {
        if (aiModel === model) {
            disposeAiModel();
            aiLoadError = error;
            updateAlphaZeroStatus();
        }
        throw error;
    });
    updateTurnText();
    return model.loading;
}

alphaZeroRetry.addEventListener("click", () => {
    if (gameOver || isReplayMode || gameModeSelect.value !== "ai" || aiDifficultySelect.value !== DIFFICULTY_ALPHAZERO) return;
    // Invalidate the interrupted AI request without changing the board or move history.
    aiGameId = createAiGameId();
    stopAiTimer();
    aiThinking = false;
    if (aiModel) disposeAiModel();
    aiLoadError = null;
    triggerAiIfNeeded();
    updateTurnText();
});

async function requestWorkerMove() {
    const gameId = aiGameId;
    await prepareAlphaZero();
    if (gameId !== aiGameId) return null;
    return sendAiWorkerRequest(aiModel, {
        type: "choose",
        boardSize,
        moves: moveHistory.map(move => ({ ...move })),
        aiColor,
        profile: "standard"
    });
}

function sendAiWorkerRequest(model, payload) {
    const { worker } = model;
    const requestId = ++aiRequestId;
    const gameId = aiGameId;
    return new Promise((resolve, reject) => {
        // Loading has no fixed deadline; changing mode or board cancels it.
        // Preserve the original 60-second error guard for an actual search.
        const timeout = payload.type === "choose"
            ? setTimeout(() => fail(new Error("AI 搜索超时")), 60000)
            : null;
        let stallTimer;
        const watchProgress = () => {
            clearTimeout(stallTimer);
            if (payload.type !== "prepare") return;
            model.stalled = false;
            stallTimer = setTimeout(() => {
                model.stalled = true;
                if (aiModel === model) updateAlphaZeroStatus();
            }, 30000);
        };

        const cleanup = () => {
            clearTimeout(timeout);
            clearTimeout(stallTimer);
            worker.removeEventListener("message", onMessage);
            worker.removeEventListener("error", onError);
            model.cancel = null;
        };
        const onMessage = event => {
            const message = event.data;
            if (!message || message.requestId !== requestId || message.gameId !== gameId) return;
            if (message.type === "progress") {
                if (payload.type !== "prepare") return;
                const labels = { manifest: "正在加载模型清单…", runtime: "正在下载推理引擎", model: "正在下载模型", initialize: "正在初始化 AlphaZero…" };
                model.status = labels[message.phase] || "正在加载 AlphaZero…";
                if (message.total > 0) model.status += `（${Math.floor(message.received / message.total * 100)}%）`;
                watchProgress();
                if (aiModel === model) updateAlphaZeroStatus();
                return;
            }
            cleanup();
            if (message.type === "error") reject(new Error(message.error));
            else resolve(message);
        };
        const onError = event => {
            fail(new Error(event.message || "AI Worker 加载失败"));
        };
        const fail = error => {
            cleanup();
            if (aiModel === model && payload.type !== "prepare") disposeAiModel();
            reject(error);
        };
        model.cancel = () => {
            cleanup();
            reject(new Error("对局已切换"));
        };
        worker.addEventListener("message", onMessage);
        worker.addEventListener("error", onError);
        watchProgress();
        try {
            worker.postMessage({ ...payload, requestId, gameId });
        } catch (error) {
            fail(error);
        }
    });
}

async function makeAiMove() {
    aiTimer = null;
    if (gameOver || isReplayMode || gameModeSelect.value !== "ai" || currentPlayer !== aiColor) {
        aiThinking = false;
        return;
    }
    const legalMoves = getLegalMoves(aiColor);
    if (legalMoves.length === 0) {
        aiThinking = false;
        return;
    }
    const difficulty = aiDifficultySelect.value;
    let bestMove;
    const requestGameId = aiGameId;
    try {
        switch (difficulty) {
            case DIFFICULTY_EASY:
                bestMove = getRandomMove(legalMoves);
                break;
            case DIFFICULTY_ALPHAZERO:
                // 各尺寸模型空盘均首选天元，首手不用等待预载。
                bestMove = aiColor === PLAYER_BLACK && moveHistory.length === 0
                    ? { row: (boardSize - 1) / 2, col: (boardSize - 1) / 2 }
                    : await requestWorkerMove();
                break;
            case DIFFICULTY_MEDIUM:
            default:
                bestMove = findBestMove(legalMoves, aiColor);
                break;
        }
    } catch (error) {
        if (requestGameId !== aiGameId) return;
        aiThinking = false;
        if (aiLoadError) {
            updateTurnText();
            return;
        }
        turnText.textContent = `AI 无法运行：${error.message}。可重新开始或切换难度。`;
        return;
    }
    if (
        requestGameId !== aiGameId
        || gameOver
        || isReplayMode
        || gameModeSelect.value !== "ai"
        || currentPlayer !== aiColor
    ) return;
    aiThinking = false;
    if (bestMove) {
        handleMove(bestMove.row, bestMove.col);
    }
}

function getRandomMove(moves) {
    const index = Math.floor(Math.random() * moves.length);
    return moves[index];
}

function findBestMove(moves, player) {
    let bestMove = null;
    let bestScore = -Infinity;
    for (const move of moves) {
        const score = evaluateMove(move.row, move.col, player);
        if (score > bestScore) {
            bestScore = score;
            bestMove = move;
        }
    }
    return bestMove;
}

function evaluateMove(row, col, player) {
    const opponent = getOpponent(player);
    board[row][col] = player;
    const aiMoves = countLegalMoves(player);
    const playerMoves = countLegalMoves(opponent);
    board[row][col] = 0;

    const mobilityScore = aiMoves - playerMoves;
    const centerScore = getCenterScore(row, col);
    const groupScore = getGroupScore(row, col, player);

    // 先比较封点数，距离和聚集程度只用于破同分。
    return WEIGHT_MOBILITY * mobilityScore + (WEIGHT_CENTER * centerScore + WEIGHT_GROUP * groupScore) / boardSize;
}

function getCenterScore(row, col) {
    const centerRow = (boardSize - 1) / 2;
    const centerCol = (boardSize - 1) / 2;
    const maxDistance = centerRow + centerCol;
    const distance = Math.abs(row - centerRow) + Math.abs(col - centerCol);

    return maxDistance - distance;
}

function getGroupScore(row, col, player) {
    let friendlyCount = 0;

    for (const [deltaRow, deltaCol] of NEIGHBOR_DIRECTIONS) {
        const neighborRow = row + deltaRow;
        const neighborCol = col + deltaCol;

        if (isInsideBoard(neighborRow, neighborCol)) {
            if (board[neighborRow][neighborCol] === player) {
                friendlyCount++;
            }
        }
    }

    return friendlyCount;
}

// ==================== 棋谱系统 ====================
function exportRecord() {
    const record = {
        version: "1.0",
        boardSize: boardSize,
        moves: moveHistory.map((move) => ({ ...move }))
    };

    const blob = new Blob([JSON.stringify(record, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    const now = new Date();
    const dateStr = now.toISOString().slice(0, 10);
    const hours = String(now.getHours()).padStart(2, "0");
    const minutes = String(now.getMinutes()).padStart(2, "0");
    const secs = String(now.getSeconds()).padStart(2, "0");
    const timeStr = hours + "-" + minutes + "-" + secs;
    link.href = url;
    link.download = `棋谱_${boardSize}x${boardSize}_${dateStr}_${timeStr}.json`;
    link.style.display = "none";
    link.target = "_blank";

    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    setTimeout(() => {
        URL.revokeObjectURL(url);
    }, 1000);
}

function importRecord(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
        try {
            const record = JSON.parse(e.target.result);
            if (validateRecord(record)) {
                replayMoves(record.boardSize, record.moves);
                enterReplayMode(record);
            } else {
                alert("棋谱文件格式不正确！");
            }
        } catch (error) {
            alert("无法解析棋谱文件！");
        }
        event.target.value = "";
    };
    reader.readAsText(file);
}

function validateRecord(record) {
    return (
        record &&
        record.version === "1.0" &&
        BOARD_SIZES.includes(record.boardSize) &&
        Array.isArray(record.moves) &&
        record.moves.every(
            (move) =>
                move && Number.isInteger(move.row) && Number.isInteger(move.col) &&
                move.row >= 0 &&
                move.row < record.boardSize &&
                move.col >= 0 &&
                move.col < record.boardSize &&
                (move.player === PLAYER_BLACK || move.player === PLAYER_WHITE)
        )
    );
}

function enterReplayMode(record) {
    stopAiTimer();
    resetAiSession();
    stopReplayTimer();
    overlay.classList.add("hidden");

    isReplayMode = true;
    isReplayPlaying = false;
    replayIndex = 0;

    boardSize = record.boardSize;
    boardSizeSelect.value = String(boardSize);
    moveHistory = record.moves.map((move) => ({ ...move }));

    applyReplayIndex(0);

    const playerColorDiv = document.getElementById("playerColorSelection");
    if (playerColorDiv) playerColorDiv.style.display = "none";
    aiDifficultySelect.disabled = true;
    aiDifficultyLabel.classList.add("disabled");
}

function exitReplayMode() {
    if (!isReplayMode) return;

    isReplayMode = false;
    isReplayPlaying = false;
    stopReplayTimer();

    applyReplayIndex(moveHistory.length);
    updateModeSpecificUI();
}

function applyReplayIndex(index) {
    replayIndex = Math.max(0, Math.min(index, moveHistory.length));

    const position = replayMoves(boardSize, moveHistory.slice(0, replayIndex));
    board = position.board;
    currentPlayer = position.currentPlayer;
    gameOver = isReplayMode || position.gameOver;
    lastPlacedPosition = null;
    if (!isReplayMode && position.gameOver) showGameResult(position.winner);

    renderBoard();
    updateTurnText();
    updateEvaluation(position.gameOver);
    updateHistoryList();
    updateReplayControls();
}

function replayFirst() {
    if (!isReplayMode) return;
    pauseReplay();
    applyReplayIndex(0);
}

function replayPrev() {
    if (!isReplayMode) return;
    pauseReplay();
    applyReplayIndex(replayIndex - 1);
}

function replayNext() {
    if (!isReplayMode) return;
    pauseReplay();
    applyReplayIndex(replayIndex + 1);
}

function replayLast() {
    if (!isReplayMode) return;
    pauseReplay();
    applyReplayIndex(moveHistory.length);
}

function toggleReplayPlay() {
    if (!isReplayMode) return;

    if (isReplayPlaying) {
        pauseReplay();
    } else {
        playReplay();
    }
}

function playReplay() {
    if (!isReplayMode) return;

    if (replayIndex >= moveHistory.length) {
        replayIndex = 0;
        applyReplayIndex(0);
    }

    isReplayPlaying = true;
    updateReplayControls();
    scheduleReplayStep();
}

function scheduleReplayStep() {
    if (!isReplayPlaying || !isReplayMode) return;

    const speed = Number(replaySpeedSelect.value);
    replayTimer = setTimeout(() => {
        if (replayIndex < moveHistory.length) {
            applyReplayIndex(replayIndex + 1);
            scheduleReplayStep();
        } else {
            pauseReplay();
        }
    }, speed);
}

function pauseReplay() {
    isReplayPlaying = false;
    stopReplayTimer();
    updateReplayControls();
}

function stopReplayTimer() {
    if (replayTimer) {
        clearTimeout(replayTimer);
        replayTimer = null;
    }
}

function handleReplaySpeedChange() {
    if (isReplayPlaying) {
        stopReplayTimer();
        scheduleReplayStep();
    }
}

function updateReplayControls() {
    if (isReplayMode) {
        replayPanel.classList.remove("hidden");
    } else {
        replayPanel.classList.add("hidden");
    }

    replayPlayPauseBtn.textContent = isReplayPlaying ? "⏸" : "▶";

    replayFirstBtn.disabled = replayIndex === 0;
    replayPrevBtn.disabled = replayIndex === 0;
    replayNextBtn.disabled = replayIndex === moveHistory.length;
    replayLastBtn.disabled = replayIndex === moveHistory.length;
}

function resumeGameFromReplay() {
    if (!isReplayMode) return;

    moveHistory = moveHistory.slice(0, replayIndex);
    exitReplayMode();

    if (gameModeSelect.value === "ai") {
        userColor = currentPlayer;
        aiColor = getOpponent(currentPlayer);
        playerColorSelect.value = String(userColor);
        updateTurnText();
    }

    saveGameState();
    triggerAiIfNeeded();
}

// ==================== 在线对战 ====================
function saveOnlineSession() {
    try {
        const session = onlineEntry || { code: onlineRoomCode, playerId: onlinePlayerId, token: onlineToken };
        sessionStorage.setItem(ONLINE_SESSION_KEY, JSON.stringify(session));
    } catch { /* Storage is optional; the current page can still play. */ }
}

function clearOnlineSession() {
    try { sessionStorage.removeItem(ONLINE_SESSION_KEY); } catch { /* ignore */ }
}

function restoreOnlineSession() {
    let session;
    try { session = JSON.parse(sessionStorage.getItem(ONLINE_SESSION_KEY)); }
    catch { clearOnlineSession(); return false; }
    if (!session) return false;
    const validCode = code => typeof code === "string" && /^[A-HJ-NP-Z2-9]{6}$/.test(code);
    const validToken = token => typeof token === "string" && /^[a-f0-9]{64}$/.test(token);
    const entry = session.kind === "entry" && validToken(session.entryKey) &&
        (session.path === "/create-room" && BOARD_SIZES.includes(session.boardSize) ||
            session.path === "/join-room" && validCode(session.code));
    if (!entry && (!validCode(session.code) || typeof session.playerId !== "string" || !session.playerId || !validToken(session.token))) {
        clearOnlineSession();
        return false;
    }
    gameModeSelect.value = "online";
    initializeGame();
    if (entry) {
        onlineEntry = session;
        showEntryPending();
        attemptOnlineEntry(session);
    } else {
        onlineRoomCode = session.code;
        onlinePlayerId = session.playerId;
        onlineToken = session.token;
        updateOnlinePanel("waiting");
        setOnlineSyncPending(true);
        onlineStatus.textContent = "正在恢复房间...";
        startOnlinePolling();
        pollServerState();
    }
    return true;
}

function refreshOnlineControls() {
    const blocked = isOnlineMode && (onlineSyncPending || !!onlineMutation || !!onlineEntry);
    for (const control of [boardSizeSelect, restartBtn, undoBtn, playAgainBtn]) control.disabled = blocked;
    if (blocked) {
        chooseBlackBtn.disabled = true;
        chooseWhiteBtn.disabled = true;
    }
    const ownsProposal = onlineState?.proposal?.by === onlinePlayerId && !!onlineState?.proposal;
    cancelProposalBtn.classList.toggle("hidden", !ownsProposal);
    cancelProposalBtn.disabled = blocked;
}

function setOnlineSyncPending(pending) {
    onlineSyncPending = pending;
    if (pending) {
        isOnlineMyTurn = false;
        dismissProposalPrompt();
        updateTurnText();
    }
    refreshOnlineControls();
}

function showConfirmDialog(message) {
    activeConfirm?.finish("dismiss");
    return new Promise(resolve => {
        const dialog = { finish(result) {
            if (activeConfirm !== dialog) return;
            activeConfirm = null;
            confirmModal.classList.add("hidden");
            confirmOkBtn.onclick = null;
            confirmCancelBtn.onclick = null;
            confirmModal.onclick = null;
            resolve(result);
        } };
        activeConfirm = dialog;
        confirmMessage.textContent = message;
        confirmTitle.textContent = "提示";
        confirmModal.classList.remove("hidden");
        confirmOkBtn.onclick = () => dialog.finish("confirm");
        confirmCancelBtn.onclick = () => dialog.finish("cancel");
        confirmModal.onclick = event => { if (event.target === confirmModal) dialog.finish("dismiss"); };
    });
}

async function apiRequest(path, method, body, token = onlineToken) {
    const headers = { "Content-Type": "application/json" };
    if (token && path !== "/create-room" && path !== "/join-room") headers.Authorization = "Bearer " + token;
    let response;
    try {
        const url = new URL("." + path, location.href);
        response = await fetch(url, {
            method, headers, mode: "same-origin", credentials: "omit", redirect: "error",
            signal: AbortSignal.timeout(10000), body: body ? JSON.stringify(body) : undefined
        });
    } catch {
        throw new Error(`无法连接到服务器 (${location.origin})`);
    }
    const raw = await response.text();
    let data;
    try { data = JSON.parse(raw); }
    catch {
        const error = new Error("服务器返回了无法识别的响应");
        error.unrecognized = true;
        error.status = response.status;
        throw error;
    }
    if (!response.ok) {
        const error = new Error(data?.error || `请求失败 ${response.status}`);
        error.status = response.status;
        throw error;
    }
    return data;
}

function roomGone(error) {
    return (error.status === 404 && error.message === "房间不存在") ||
        (error.status === 403 && error.message === "未授权");
}

function validRoomState(state) {
    return state && state.code === onlineRoomCode && Number.isInteger(state.revision) &&
        Number.isInteger(state.round) && BOARD_SIZES.includes(state.boardSize) &&
        Array.isArray(state.players) && Array.isArray(state.moveHistory) && Array.isArray(state.board);
}

function startOnlinePolling() {
    stopOnlinePolling();
    onlinePollingTimer = setInterval(() => pollServerState(false), 500);
}

function stopOnlinePolling() {
    if (onlinePollingTimer) clearInterval(onlinePollingTimer);
    onlinePollingTimer = null;
}

async function pollServerState(force = true) {
    if (!onlineRoomCode || !onlineToken || pollingToken === onlineToken || (!force && Date.now() < retryPollAt)) return;
    const token = onlineToken;
    pollingToken = token;
    try {
        const state = await apiRequest(`/room-state?room=${onlineRoomCode}`, "GET", undefined, token);
        if (onlineToken !== token) return;
        if (!validRoomState(state)) throw new Error("房间状态格式异常");
        pollFailures = 0;
        retryPollAt = 0;
        setOnlineSyncPending(false);
        applyServerState(state);
    } catch (error) {
        if (onlineToken !== token) return;
        if (roomGone(error)) handleLeftRoom("你已离开房间或房间已解散");
        else {
            pollFailures++;
            retryPollAt = Date.now() + Math.min(10000, 500 * 2 ** Math.min(pollFailures, 5));
            setOnlineSyncPending(true);
            onlineStatus.textContent = "房间同步失败，正在重连...";
        }
    } finally {
        if (pollingToken === token) pollingToken = null;
    }
}

function createRoom() {
    return beginOnlineEntry("/create-room", { boardSize: Number(boardSizeSelect.value) });
}

function joinRoom() {
    const code = roomCodeInput.value.trim().toUpperCase();
    if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) {
        onlineStatus.textContent = `请输入 ${ROOM_CODE_LENGTH} 位有效房间号`;
        return;
    }
    return joinServerRoom(code);
}

function joinServerRoom(code) {
    return beginOnlineEntry("/join-room", { code });
}

function showEntryPending() {
    createRoomBtn.disabled = joinRoomBtn.disabled = roomCodeInput.disabled = true;
    leaveRoomBtn.classList.remove("hidden");
    setOnlineSyncPending(true);
    onlineStatus.textContent = "正在进入房间...";
}

function beginOnlineEntry(path, data) {
    if (!isOnlineMode || onlineEntry || onlineToken) return;
    if (pendingLeaves.length) {
        onlineStatus.textContent = "正在确认离开旧房间，请稍候...";
        processPendingLeaves();
        return;
    }
    const entryKey = Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, "0")).join("");
    const entry = { kind: "entry", path, entryKey, ...data };
    onlineEntry = entry;
    saveOnlineSession();
    showEntryPending();
    return attemptOnlineEntry(entry);
}

async function attemptOnlineEntry(entry, failures = 0) {
    try {
        const { kind, path, ...body } = entry;
        const data = await apiRequest(path, "POST", body, null);
        const credentials = { code: data.code, playerId: data.playerId, token: data.playerToken };
        if (onlineEntry !== entry || !isOnlineMode) {
            // A switch of mode/exit may have happened while the request was in flight.
            await queueLeave(credentials);
            return;
        }
        onlineEntry = null;
        onlineRoomCode = credentials.code;
        onlinePlayerId = credentials.playerId;
        onlineToken = credentials.token;
        onlineState = null;
        saveOnlineSession();
        updateOnlinePanel("waiting");
        onlineStatus.textContent = "正在同步房间...";
        startOnlinePolling();
        return pollServerState();
    } catch (error) {
        if (onlineEntry !== entry) return;
        if ([400, 401, 403, 404, 405, 415].includes(error.status) || (error.unrecognized && error.status < 300)) {
            onlineEntry = null;
            clearOnlineSession();
            setOnlineSyncPending(false);
            updateOnlinePanel("idle");
            onlineStatus.textContent = error.message;
        } else {
            onlineStatus.textContent = "未能进入房间，正在重试...";
            onlineEntryTimer = setTimeout(() => {
                onlineEntryTimer = null;
                if (onlineEntry === entry) attemptOnlineEntry(entry, failures + 1);
            }, Math.min(15000, 1000 * 2 ** Math.min(failures, 4)));
        }
    }
}

async function sendOnlineAction(path, data, checkRevision = true) {
    if (!onlineToken || !onlineState || onlineSyncPending || onlineMutation) return false;
    const token = onlineToken;
    const mutation = { token };
    onlineMutation = mutation;
    refreshOnlineControls();
    try {
        const body = { code: onlineRoomCode, playerId: onlinePlayerId, ...data };
        if (checkRevision) body.expectedRevision = onlineState.revision;
        const response = await apiRequest(path, "POST", body, token);
        if (onlineToken !== token) return false;
        if (!validRoomState(response?.state)) throw new Error("房间状态格式异常");
        applyServerState(response.state);
        return true;
    } catch (error) {
        if (onlineToken === token) {
            if (!error.status || error.unrecognized || error.status === 429 || error.status >= 500) {
                setOnlineSyncPending(true);
                onlineStatus.textContent = "操作结果未确认，正在重连...";
            } else if (roomGone(error)) handleLeftRoom("你已离开房间或房间已解散");
            else alert(error.message);
        }
        return false;
    } finally {
        if (onlineMutation === mutation) {
            onlineMutation = null;
            if (onlineState && !onlineSyncPending) updateOnlinePanel(onlinePhase, onlineState);
            refreshOnlineControls();
            if (onlineToken === token && !onlineSyncPending) {
                // Keep the status/proposal from the latest snapshot (also after a rejected action).
                if (onlineState) updateOnlineStatus(onlineState);
                pollServerState();
            }
        }
    }
}

const proposalRoutes = { resize: "/change-board-size", restart: "/restart", undo: "/undo", rematch: "/rematch" };
function respondToProposal(proposal, action) {
    if (onlineState?.proposal?.id !== proposal.id) return false;
    return sendOnlineAction(proposalRoutes[proposal.kind], { action, proposalId: proposal.id }, false);
}

function proposeOnline(kind, extra = {}) {
    const current = onlineState?.proposal;
    if (current) {
        const resetKinds = ["rematch", "restart"];
        if (resetKinds.includes(kind) && resetKinds.includes(current.kind) && current.by !== onlinePlayerId) {
            return respondToProposal(current, "approve");
        }
        if (current.by !== onlinePlayerId || current.kind !== kind) alert("已有待处理的提议，请先处理");
        return false;
    }
    return sendOnlineAction(proposalRoutes[kind], { action: "propose", ...extra });
}

function sendOnlineMove(row, col) { return sendOnlineAction("/move", { row, col }); }
function sendRematchRequest() { return proposeOnline("rematch"); }
function sendChangeBoardSizeRequest(boardSize) { return proposeOnline("resize", { boardSize }); }
function sendRestartRequest() { return proposeOnline("restart"); }
function sendUndoRequest() { return proposeOnline("undo"); }

function dismissProposalPrompt() {
    const prompt = activeProposalPrompt;
    activeProposalPrompt = null;
    if (prompt && activeConfirm === prompt.dialog) prompt.dialog.finish("dismiss");
}

function syncProposalPrompt(proposal) {
    if (activeProposalPrompt && activeProposalPrompt.id !== proposal?.id) dismissProposalPrompt();
    if (!proposal || proposal.by === onlinePlayerId || proposal.kind === "rematch" ||
        activeProposalPrompt || activeConfirm || onlineSyncPending || onlineMutation) return;
    const text = { resize: `将棋盘大小改为 ${proposal.boardSize}×${proposal.boardSize}`,
        restart: "重新开始当前棋局", undo: "悔掉上一步" }[proposal.kind];
    const token = onlineToken;
    const result = showConfirmDialog(`对方提议${text}，是否同意？`);
    const prompt = { id: proposal.id, dialog: activeConfirm };
    activeProposalPrompt = prompt;
    result.then(async choice => {
        if (activeProposalPrompt !== prompt || onlineToken !== token || onlineState?.proposal?.id !== proposal.id) return;
        if (choice === "confirm" || choice === "cancel") await respondToProposal(proposal, choice === "confirm" ? "approve" : "reject");
    }).finally(() => { if (activeProposalPrompt === prompt) activeProposalPrompt = null; });
}

function updateOnlineStatus(state) {
    const proposal = state.proposal;
    if (proposal) {
        const mine = proposal.by === onlinePlayerId;
        const text = { resize: `改为 ${proposal.boardSize}×${proposal.boardSize}`, restart: "重新开始", undo: "悔棋", rematch: "再来一局" }[proposal.kind];
        onlineStatus.textContent = mine ? `已提议${text}，等待对方同意...` : `对方提议${text}，等待你确认...`;
    }
    if (state.players.some(p => p.id !== onlinePlayerId && !p.connected)) {
        onlineStatus.textContent += "（对手暂时离线，等待重连）";
    }
}

function applyServerState(state) {
    if (!state || !onlineToken || state.code !== onlineRoomCode || !Number.isInteger(state.revision) ||
        state.revision < (onlineState?.revision ?? -1)) return;
    if (!state.players.some(p => p.id === onlinePlayerId)) {
        handleLeftRoom("你已离开房间或房间已解散");
        return;
    }
    const oldPhase = onlinePhase;
    const oldColor = onlineColor;
    const wasGameOver = gameOver;
    const movesChanged = moveHistory.length !== state.moveHistory.length || moveHistory.some((m, i) => {
        const n = state.moveHistory[i];
        return !n || m.row !== n.row || m.col !== n.col || m.player !== n.player;
    });
    const boardChanged = boardSize !== state.boardSize || board.some((row, r) => row.some((v, c) => v !== state.board[r][c]));
    if (state.moveHistory.length > moveHistory.length) {
        const last = state.moveHistory.at(-1);
        lastPlacedPosition = { row: last.row, col: last.col };
    } else lastPlacedPosition = null;
    onlineState = state;
    onlineColor = state.myColor;
    onlinePhase = state.phase;
    boardSize = state.boardSize;
    board = state.board.map(row => [...row]);
    currentPlayer = state.currentPlayer;
    gameOver = state.gameOver;
    moveHistory = state.moveHistory.map(move => ({ ...move }));
    isOnlineMyTurn = !onlineSyncPending && !gameOver && currentPlayer === onlineColor;
    const newResult = gameOver && (!wasGameOver || boardChanged || movesChanged);
    if (boardChanged || movesChanged || newResult || oldColor !== onlineColor || oldPhase !== onlinePhase) renderBoard(newResult);
    updateTurnText();
    if (boardChanged || movesChanged || oldColor !== onlineColor || oldPhase !== onlinePhase) updateEvaluation();
    if (movesChanged) updateHistoryList();
    boardSizeSelect.value = previousBoardSize = String(boardSize);
    updateOnlinePanel(onlinePhase, state);
    updateOnlineStatus(state);
    if (gameOver) {
        const result = state.winner === 0 ? "平局！" : `${PLAYER_NAMES[state.winner]}获胜！`;
        turnText.textContent = `游戏结束：${result}`;
        if (newResult) showGameResult(state.winner, true);
        if (state.proposal?.kind === "rematch" && state.proposal.by === onlinePlayerId) resultText.textContent = `${result}\n等待对方同意再来一局...`;
        else resultText.textContent = result;
    } else overlay.classList.add("hidden");
    refreshOnlineControls();
    syncProposalPrompt(state.proposal);
    if (state.players.length === 1 && oldPhase !== "waiting") alert("对手已离开房间");
}

function savePendingLeaves() {
    try {
        if (pendingLeaves.length) sessionStorage.setItem(ONLINE_LEAVES_KEY, JSON.stringify(pendingLeaves));
        else sessionStorage.removeItem(ONLINE_LEAVES_KEY);
    } catch { /* Room expiry still releases abandoned seats. */ }
}

function restorePendingLeaves() {
    try {
        const saved = JSON.parse(sessionStorage.getItem(ONLINE_LEAVES_KEY));
        const validKey = key => typeof key === "string" && /^[a-f0-9]{64}$/.test(key);
        if (Array.isArray(saved)) pendingLeaves = saved.filter(p => p && (validKey(p.entryKey) ||
            typeof p.code === "string" && /^[A-HJ-NP-Z2-9]{6}$/.test(p.code) && typeof p.playerId === "string" && validKey(p.token)));
    } catch { /* ignore */ }
    if (pendingLeaves.length) processPendingLeaves();
}

function queueLeave(credentials) {
    if (!credentials.entryKey && (!credentials.code || !credentials.token || !credentials.playerId)) return;
    const key = credentials.entryKey || credentials.token;
    if (!pendingLeaves.some(p => (p.entryKey || p.token) === key)) pendingLeaves.push(credentials);
    savePendingLeaves();
    if (isOnlineMode && !onlineToken && !onlineEntry) updateOnlinePanel("idle");
    return processPendingLeaves();
}

async function processPendingLeaves() {
    if (processingLeaves) return;
    processingLeaves = true;
    if (pendingLeaveTimer !== null) clearTimeout(pendingLeaveTimer);
    pendingLeaveTimer = null;
    try {
        for (const credentials of [...pendingLeaves]) {
            try {
                if (credentials.entryKey) await apiRequest("/cancel-entry", "POST", { entryKey: credentials.entryKey }, null);
                else await apiRequest("/leave-room", "POST", { code: credentials.code, playerId: credentials.playerId }, credentials.token);
            } catch (error) {
                if (!roomGone(error)) continue;
            }
            pendingLeaves = pendingLeaves.filter(p => p !== credentials);
            savePendingLeaves();
        }
    } finally {
        processingLeaves = false;
        if (pendingLeaves.length) pendingLeaveTimer = setTimeout(processPendingLeaves, 5000);
        if (isOnlineMode && !onlineEntry && !onlineToken) updateOnlinePanel("idle");
    }
}

function clearOnlineRoom() {
    stopOnlinePolling();
    if (onlineEntryTimer !== null) clearTimeout(onlineEntryTimer);
    onlineEntryTimer = null;
    onlineEntry = null;
    dismissProposalPrompt();
    activeConfirm?.finish("dismiss");
    clearOnlineSession();
    onlineRoomCode = onlinePlayerId = onlineToken = onlineColor = onlineState = onlineMutation = null;
    pollingToken = null;
    pollFailures = retryPollAt = 0;
    onlinePhase = "waiting";
    isOnlineMyTurn = false;
    setOnlineSyncPending(false);
    resetToIdleState();
    updateOnlinePanel("idle");
}

function leaveRoom() {
    const credentials = onlineEntry ? { entryKey: onlineEntry.entryKey } :
        { code: onlineRoomCode, playerId: onlinePlayerId, token: onlineToken };
    clearOnlineRoom();
    return queueLeave(credentials);
}

function handleLeftRoom(reason) {
    clearOnlineRoom();
    alert(reason);
}

function updateOnlinePanel(state, stateData) {
    if (state === "idle") {
        onlineStatus.textContent = pendingLeaves.length ? "正在确认离开旧房间..." : "";
        roomCodeDisplay.classList.add("hidden");
        leaveRoomBtn.classList.add("hidden");
        createRoomBtn.disabled = !!pendingLeaves.length;
        joinRoomBtn.disabled = !!pendingLeaves.length;
        roomCodeInput.disabled = !!pendingLeaves.length;
        roomCodeInput.value = "";
        const colorDiv = document.getElementById("colorSelection");
        if (colorDiv) colorDiv.classList.add("hidden");
        return;
    }

    if (state === "waiting") {
        onlineStatus.textContent = "等待对手加入...";
        roomCodeDisplay.textContent = `房间号(点击复制)：${onlineRoomCode}`;
        roomCodeDisplay.classList.remove("hidden");
        leaveRoomBtn.classList.remove("hidden");
        createRoomBtn.disabled = true;
        joinRoomBtn.disabled = true;
        roomCodeInput.disabled = true;
        const colorDiv = document.getElementById("colorSelection");
        if (colorDiv) colorDiv.classList.add("hidden");
        return;
    }

    if (state === "color_selection") {
        onlineStatus.textContent = "选择棋子颜色";
        roomCodeDisplay.textContent = `房间号：${onlineRoomCode}`;
        roomCodeDisplay.classList.remove("hidden");
        leaveRoomBtn.classList.remove("hidden");
        createRoomBtn.disabled = true;
        joinRoomBtn.disabled = true;
        roomCodeInput.disabled = true;

        const colorDiv = document.getElementById("colorSelection");
        if (colorDiv) colorDiv.classList.remove("hidden");

        const me = stateData?.players?.find((p) => p.id === onlinePlayerId);
        const other = stateData?.players?.find((p) => p.id !== onlinePlayerId);

        let blackDisabled = false;
        let whiteDisabled = false;
        let blackText = "⚫ 黑棋";
        let whiteText = "⚪ 白棋";
        let statusMsg = "";

        if (me) {
            const mySelected = me.selectedColor;
            const otherSelected = other?.selectedColor;

            if (mySelected === 1) {
                blackDisabled = true;
                blackText = "⚫ 黑棋 (已选)";
                if (otherSelected === 2) {
                    whiteDisabled = true;
                    whiteText = "⚪ 白棋 (对方已选)";
                } else {
                    whiteDisabled = false;
                    whiteText = "⚪ 白棋";
                }
            } else if (mySelected === 2) {
                whiteDisabled = true;
                whiteText = "⚪ 白棋 (已选)";
                if (otherSelected === 1) {
                    blackDisabled = true;
                    blackText = "⚫ 黑棋 (对方已选)";
                } else {
                    blackDisabled = false;
                    blackText = "⚫ 黑棋";
                }
            } else {
                if (otherSelected === 1) {
                    blackDisabled = true;
                    blackText = "⚫ 黑棋 (对方已选)";
                    whiteDisabled = false;
                    whiteText = "⚪ 白棋";
                } else if (otherSelected === 2) {
                    whiteDisabled = true;
                    whiteText = "⚪ 白棋 (对方已选)";
                    blackDisabled = false;
                    blackText = "⚫ 黑棋";
                } else {
                    blackDisabled = false;
                    whiteDisabled = false;
                    blackText = "⚫ 黑棋";
                    whiteText = "⚪ 白棋";
                }
            }

            if (otherSelected) {
                const otherName = otherSelected === 1 ? "黑棋" : "白棋";
                if (mySelected) {
                    const myName = mySelected === 1 ? "黑棋" : "白棋";
                    statusMsg = `你已选择 ${myName}，对方已选择 ${otherName}`;
                } else {
                    const available = otherSelected === 1 ? "白棋" : "黑棋";
                    statusMsg = `对方已选择 ${otherName}，你只能选择 ${available}`;
                }
            } else {
                if (mySelected) {
                    const myName = mySelected === 1 ? "黑棋" : "白棋";
                    statusMsg = `你已选择 ${myName}，等待对方选择...`;
                } else {
                    statusMsg = "";
                }
            }
        } else {
            blackDisabled = false;
            whiteDisabled = false;
            statusMsg = "请选择你的棋子颜色";
        }

        chooseBlackBtn.disabled = blackDisabled;
        chooseWhiteBtn.disabled = whiteDisabled;
        chooseBlackBtn.textContent = blackText;
        chooseWhiteBtn.textContent = whiteText;
        colorStatus.textContent = statusMsg;

        return;
    }

    if (state === "playing") {
        const colorDiv = document.getElementById("colorSelection");
        if (colorDiv) colorDiv.classList.add("hidden");

        if (onlineColor === null || !onlineRoomCode) {
            updateOnlinePanel("idle");
            return;
        }
        const colorText = onlineColor === PLAYER_BLACK ? "黑棋" : "白棋";
        onlineStatus.textContent = "联机对战中";
        roomCodeDisplay.textContent = `房间号：${onlineRoomCode}`;
        roomCodeDisplay.classList.remove("hidden");
        leaveRoomBtn.classList.remove("hidden");
        createRoomBtn.disabled = true;
        joinRoomBtn.disabled = true;
        roomCodeInput.disabled = true;
    }
}

function chooseColor(color) {
    if (!onlineRoomCode || !onlinePlayerId) {
        alert("请先加入房间");
        return;
    }
    return sendOnlineAction("/choose-color", { color, expectedRound: onlineState?.round }, false);
}

if (chooseBlackBtn) {
    chooseBlackBtn.addEventListener("click", () => chooseColor(1));
}
if (chooseWhiteBtn) {
    chooseWhiteBtn.addEventListener("click", () => chooseColor(2));
}

// ==================== 启动游戏 ====================
loadSavedTheme();
restorePendingLeaves();
if (!restoreOnlineSession() && !loadGameState()) {
    initializeGame();
}

// Observe width changes (including scrollbar changes and different board sizes).
if (typeof window !== "undefined") {
    updatePageLayout();
    window.addEventListener("resize", updatePageLayout);
    if (typeof ResizeObserver !== "undefined") {
        const layoutObserver = new ResizeObserver(updatePageLayout);
        layoutObserver.observe(document.body);
        layoutObserver.observe(document.getElementById("boardContainer"));
    }
}
