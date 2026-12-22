import { replayMoves } from "../mcts/chess-engine.js";
import { createEvaluator, runtimeAsset, setRuntimeBinary } from "./inference.mjs?v=pages-1";
import { downloadVerifiedAsset } from "./download.mjs?v=pages-1";
import { chooseMove } from "./search.mjs?v=board13";

const manifestUrl = new URL("./models/manifest.json", import.meta.url);
let manifest;
let loadedModel;
let evaluate;
let runtimeDownloaded = false;

async function loadModel(size, report) {
    if (!manifest) {
        report("manifest");
        const response = await fetch(manifestUrl, { cache: "no-cache" });
        if (!response.ok) throw new Error(`模型清单加载失败（HTTP ${response.status}）`);
        manifest = await response.json();
    }
    if (manifest.formatVersion !== 1 || manifest.threshold !== 2) throw new Error("模型规则版本不匹配");
    const model = manifest.models[size];
    if (!model || model.boardSize !== size) throw new Error(`当前没有 ${size}×${size} 模型`);
    if (loadedModel !== model.id) {
        if (!runtimeDownloaded) {
            const bytes = await downloadVerifiedAsset(runtimeAsset,
                (received, total) => report("runtime", received, total));
            setRuntimeBinary(bytes);
            runtimeDownloaded = true;
        }
        const modelUrl = new URL(model.path, manifestUrl);
        modelUrl.searchParams.set("v", model.sha256);
        // Newly exported models stay same-origin until pinned to a published commit.
        const cdnUrl = /^[a-f0-9]{40}$/.test(model.cdnCommit)
            ? `https://cdn.jsdelivr.net/gh/thudyq/Zone-Lock-Chess@${model.cdnCommit}/az_web/models/${model.path}`
            : null;
        const weights = await downloadVerifiedAsset({ ...model, url: modelUrl, cdnUrl },
            (received, total) => report("model", received, total));
        report("initialize");
        const evaluator = await createEvaluator(weights);
        await evaluator(replayMoves(size, []));
        evaluate = evaluator;
        loadedModel = model.id;
    }
    return model;
}

self.onmessage = async ({ data: message }) => {
    if (message?.type !== "choose" && message?.type !== "prepare") return;
    const { requestId, gameId, boardSize, moves, aiColor, profile } = message;
    const report = (phase, received, total) => self.postMessage({
        type: "progress", requestId, gameId, phase, received, total
    });
    try {
        if (message.type === "prepare") {
            await loadModel(boardSize, report);
            self.postMessage({ type: "ready", requestId, gameId });
            return;
        }
        const env = replayMoves(boardSize, moves);
        if (env.currentPlayer !== aiColor || env.gameOver) throw new Error("当前局面不可搜索");
        const model = await loadModel(boardSize, report);
        const settings = model.search[profile];
        if (!settings) throw new Error("当前棋盘不支持此搜索档位");
        const result = await chooseMove(env, evaluate, settings, model.cPuct);
        self.postMessage({ type: "result", requestId, gameId, ...result });
    } catch (error) {
        self.postMessage({ type: "error", requestId, gameId, error: error.message });
    }
};
