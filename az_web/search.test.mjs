import assert from "node:assert/strict";
import test from "node:test";

import { replayMoves } from "../mcts/chess-engine.js";
import { chooseMove } from "./search.mjs";

const flat = async env => ({ policy: new Float32Array(env.cellCount), value: 0 });

// Exhaust all legal replies, including moves on isolated cells, using only
// the site's auto-fill rules as the reference.
function minimax(env) {
    if (env.gameOver) return env.winner === 0 ? 0 : env.winner === env.currentPlayer ? 1 : -1;
    let best = -1;
    for (const move of env.legalMoves()) {
        const child = env.clone();
        child.step(move);
        best = Math.max(best, -minimax(child));
        if (best === 1) break;
    }
    return best;
}

for (const size of [7, 9, 11]) {
    test(`${size}x${size} exact results and moves agree with exhaustive play`, async () => {
        let seed = size, checked = 0;
        for (let game = 0; game < 40; game++) {
            const env = replayMoves(size, []);
            while (!env.gameOver && env.legalCount(1) + env.legalCount(2) > 8) {
                const moves = env.legalMoves();
                seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
                env.step(moves[seed % moves.length]);
            }
            if (env.gameOver) continue;
            const expected = minimax(env);
            const move = await chooseMove(env, () => assert.fail("Unexpected inference"), { simulations: 64 }, 1.5);
            assert.ok(move.exact);
            if (move.value !== undefined) {
                assert.ok(move.value === expected);
                checked++;
            }
            env.step(move);
            assert.ok(-minimax(env) === expected);
        }
        assert.ok(checked > 0);
    });
}

test("PUCT completes fixed and adaptive budgets", async () => {
    const env = replayMoves(9, []);
    const fixed = await chooseMove(env, flat, { simulations: 64 }, 1.5);
    assert.equal(fixed.simulations, 64);
    assert.ok(env.isLegalMove(fixed.row, fixed.col));
    const profile = { simulations: 64, extendTo: 128, visitGap: 2 };
    const move = await chooseMove(env, flat, profile, 1.5);
    assert.equal(move.simulations, 128);
    assert.ok(env.isLegalMove(move.row, move.col));
});

test("slow inference does not truncate the simulation budget", async () => {
    const env = replayMoves(9, []);
    let calls = 0;
    const slow = async s => {
        if (++calls === 1) await new Promise(resolve => setTimeout(resolve, 900));
        return flat(s);
    };
    const move = await chooseMove(env, slow, { simulations: 64 }, 1.5);
    assert.equal(move.simulations, 64);
    assert.ok(env.isLegalMove(move.row, move.col));
});
