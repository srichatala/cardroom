import assert from "node:assert/strict";
import test from "node:test";
import { canPlaceBlindBet, compareTeenPattiHands, createDeck, isValidRummyHand } from "./game.js";
import type { Card } from "../shared/protocol.js";

function hand(spec: Array<[Card["suit"], Card["rank"]]>): Card[] {
  return spec.map(([suit, rank]) => ({ id: `${suit}-${rank}`, suit, rank }));
}

test("a deck has 52 unique cards", () => {
  const deck = createDeck();
  assert.equal(deck.length, 52);
  assert.equal(new Set(deck.map((card) => card.id)).size, 52);
});

test("multiple decks have unique physical card IDs", () => {
  const deck = createDeck(2);
  assert.equal(deck.length, 104);
  assert.equal(new Set(deck.map((card) => card.id)).size, 104);
});

test("rummy requires thirteen cards and a pure sequence", () => {
  const valid = hand([
    ["hearts", 2], ["hearts", 3], ["hearts", 4],
    ["clubs", 5], ["clubs", 6], ["clubs", 7],
    ["clubs", 8], ["diamonds", 8], ["spades", 8],
    ["clubs", 9], ["diamonds", 9], ["hearts", 9], ["spades", 9],
  ]);
  const setsOnly = hand([
    ["clubs", 2], ["diamonds", 2], ["hearts", 2],
    ["clubs", 6], ["diamonds", 6], ["hearts", 6],
    ["clubs", 10], ["diamonds", 10], ["hearts", 10],
    ["clubs", 14], ["diamonds", 14], ["hearts", 14], ["spades", 14],
  ]);
  const aceLowSequence = hand([
    ["hearts", 14], ["hearts", 2], ["hearts", 3],
    ["clubs", 4], ["clubs", 5], ["clubs", 6],
    ["clubs", 7], ["diamonds", 7], ["hearts", 7],
    ["clubs", 8], ["diamonds", 8], ["hearts", 8], ["spades", 8],
  ]);
  assert.equal(isValidRummyHand(valid), true);
  assert.equal(isValidRummyHand(valid.slice(1)), false);
  assert.equal(isValidRummyHand(setsOnly), false);
  assert.equal(isValidRummyHand(aceLowSequence), true);
});

test("rummy jokers can complete an impure meld but not replace a pure sequence", () => {
  const withJoker = hand([
    ["hearts", 2], ["hearts", 3], ["hearts", 4],
    ["hearts", 5], ["hearts", 6], ["clubs", 10],
    ["clubs", 8], ["diamonds", 8], ["hearts", 8],
    ["clubs", 9], ["diamonds", 9], ["hearts", 9], ["spades", 9],
  ]);
  const withoutPureSequence = hand([
    ["hearts", 2], ["hearts", 3], ["clubs", 10],
    ["hearts", 5], ["hearts", 6], ["spades", 10],
    ["clubs", 8], ["diamonds", 8], ["hearts", 8],
    ["clubs", 9], ["diamonds", 9], ["hearts", 9], ["spades", 9],
  ]);
  assert.equal(isValidRummyHand(withJoker, 10), true);
  assert.equal(isValidRummyHand(withJoker), false);
  assert.equal(isValidRummyHand(withoutPureSequence, 10), false);
});

test("Teen Patti compares hand categories and recognizes A-2-3 as a low sequence", () => {
  const trail = hand([["clubs", 7], ["diamonds", 7], ["hearts", 7]]);
  const pureSequence = hand([["hearts", 2], ["hearts", 3], ["hearts", 4]]);
  const aceLow = hand([["clubs", 14], ["diamonds", 2], ["spades", 3]]);
  const highCard = hand([["clubs", 14], ["diamonds", 10], ["spades", 4]]);
  assert.ok(compareTeenPattiHands(trail, pureSequence) > 0);
  assert.ok(compareTeenPattiHands(pureSequence, aceLow) > 0);
  assert.ok(compareTeenPattiHands(aceLow, highCard) > 0);
});

test("a player who has seen their cards cannot place a blind bet", () => {
  assert.equal(canPlaceBlindBet(false), true);
  assert.equal(canPlaceBlindBet(true), false);
});
