import { candidates, settledValue, solveEndgame } from "./endgame.mjs";

export const SEARCH_TIME_MS = 860;

function makeNode(prior = 1, move = null, env = null) {
    return { env, move, prior, visits: 0, valueSum: 0, children: null };
}

async function expand(node, evaluate) {
    const moves = candidates(node.env);
    if (!moves.length) return settledValue(node.env);
    const { policy, value } = await evaluate(node.env);
    const size = node.env.size;
    const logits = moves.map(({ row, col }) => policy[row * size + col]);
    const maxLogit = Math.max(...logits);
    const weights = logits.map(logit => Math.exp(logit - maxLogit));
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    node.children = moves.map((move, index) => makeNode(weights[index] / total, move));
    return value;
}

function select(node, cPuct) {
    const scale = cPuct * Math.sqrt(Math.max(1, node.visits));
    let best;
    let bestScore = -Infinity;
    for (const child of node.children) {
        const q = child.visits ? child.valueSum / child.visits : 0;
        const score = -q + scale * child.prior / (1 + child.visits);
        if (score > bestScore) {
            best = child;
            bestScore = score;
        }
    }
    return best;
}

function leaders(root) {
    // Children are in row-major order, so equal visits keep the lower index.
    const ranked = [...root.children].sort((a, b) => b.visits - a.visits);
    return [ranked[0], ranked[1]];
}

export async function chooseMove(env, evaluate, settings, cPuct, report) {
    if (env.gameOver) throw new Error("棋局已结束");
    const start = performance.now();
    const deadline = start + (settings.timeLimitMs ?? SEARCH_TIME_MS);
    const proof = solveEndgame(env, Math.min(start + 180, deadline));
    if (proof) return { ...proof, simulations: 0, visits: 0, exact: true };
    const root = makeNode(1, null, env);
    await expand(root, evaluate);
    if (!root.children) return { ...env.legalMoves()[0], simulations: 0, visits: 0, exact: true };

    async function simulate() {
        const path = [root];
        let node = root;
        while (node.children) {
            const parent = node;
            node = select(parent, cPuct);
            if (!node.env) {
                node.env = parent.env.clone();
                node.env.step(node.move);
            }
            path.push(node);
        }

        const { winner, currentPlayer } = node.env;
        let value = winner === null ? await expand(node, evaluate)
            : winner === 0 ? 0 : winner === currentPlayer ? 1 : -1;
        for (let index = path.length - 1; index >= 0; index--) {
            path[index].visits++;
            path[index].valueSum += value;
            value = -value;
        }
    }

    const policyBest = root.children.reduce((a, b) => a.prior >= b.prior ? a : b);
    function result(partial = true) {
        const [best] = leaders(root);
        // A partial pass may leave every explored move tied at one visit.
        const choice = partial && best.visits <= 1 ? policyBest : best;
        return { ...choice.move, simulations: root.visits, visits: choice.visits };
    }
    async function runUntil(limit) {
        while (root.visits < limit && performance.now() < deadline) {
            await simulate();
            if (root.visits % 16 === 0) report?.(result());
        }
    }
    report?.(result());
    await runUntil(settings.simulations);
    const [first, second] = leaders(root);
    const eligiblePlayer = settings.extendForPlayer == null || env.currentPlayer === settings.extendForPlayer;
    const lowLeaderVisits = settings.maxLeaderVisits != null && first.visits <= settings.maxLeaderVisits;
    const closeLeaders = settings.visitGap != null && second && first.visits - second.visits <= settings.visitGap;
    const extend = settings.extendTo && eligiblePlayer && (lowLeaderVisits || closeLeaders);
    if (extend) await runUntil(settings.extendTo);
    return result(root.visits < (extend ? settings.extendTo : settings.simulations));
}
