import assert from "node:assert/strict";
import test from "node:test";

import { replayMoves } from "../mcts/chess-engine.js";
import { candidates, settledValue, solveEndgame } from "./endgame.mjs";
import { chooseMove } from "./search.mjs";

const settings = { rootWidth: 16, simulations: 128 };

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

for (const size of [7, 9, 11, 13]) {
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

test("13x13 sequential halving completes its budget and returns a legal move", async () => {
    const env = replayMoves(13, []);
    const move = await chooseMove(env, flat, settings, 1.5);
    assert.equal(move.visits, 30);
    assert.equal(move.simulations, 128);
    assert.ok(env.isLegalMove(move.row, move.col));
    assert.equal(env.legalCount(), 169);
});

test("13x13 slow inference still completes the full halving budget", async () => {
    const env = replayMoves(13, []);
    let calls = 0;
    const slow = async s => {
        if (++calls === 1) await new Promise(resolve => setTimeout(resolve, 900));
        return flat(s);
    };
    const move = await chooseMove(env, slow, settings, 1.5);
    assert.equal(move.simulations, 128);
    assert.ok(env.isLegalMove(move.row, move.col));
});

test("13x13 white can only draw at A2, then both colors have independent cells", async () => {
    const actions = [
        84, 98, 70, 109, 59, 82, 86, 120, 48, 93, 75, 19, 149, 55, 113, 115, 53, 131, 37,
        34, 134, 63, 105, 125, 43, 140, 28, 167, 1, 26, 142, 23, 145, 78, 90, 8, 160, 151,
        17, 156, 12, 3, 165, 45, 123, 137, 101, 39, 67, 168, 31, 116, 51, 117, 66, 5, 162,
    ];
    const env = replayMoves(13, actions.map((i, ply) => ({
        row: Math.floor(i / 13), col: i % 13, player: 1 + ply % 2,
    })));
    const noNet = () => assert.fail("No inference needed in a solved position");
    const move = await chooseMove(env, noNet, settings, 1.5);
    assert.deepEqual(move, { row: 1, col: 0, value: 0, simulations: 0, visits: 0, exact: true });
    const loss = env.clone();
    loss.step({ row: 0, col: 10 });
    assert.equal(solveEndgame(loss, Infinity).value, 1);

    env.step(move);
    env.step({ row: 12, col: 2 });
    env.step({ row: 0, col: 10 });
    assert.equal(candidates(env).length, 0);
    assert.equal(settledValue(env), 0);
    const tail = await chooseMove(env, noNet, settings, 1.5);
    assert.ok(tail.exact && env.isLegalMove(tail.row, tail.col));
    while (!env.gameOver) env.step(env.legalMoves()[0]);
    assert.equal(env.winner, 0);
});
