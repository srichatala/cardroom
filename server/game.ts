import type { Card, Rank, Suit } from "../shared/protocol.js";

const suits: Suit[] = ["clubs", "diamonds", "hearts", "spades"];
const ranks: Rank[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

export function createDeck(deckCount = 1): Card[] {
  return Array.from({ length: deckCount }, (_, deckIndex) =>
    suits.flatMap((suit) =>
      ranks.map((rank) => ({
        id: deckCount === 1 ? `${suit}-${rank}` : `${deckIndex}-${suit}-${rank}`,
        suit,
        rank,
      })),
    ),
  ).flat();
}

export function shuffle<T>(cards: T[]): T[] {
  const shuffled = [...cards];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }
  return shuffled;
}

type Meld = { indexes: number[]; pureSequence: boolean };

export function canPlaceBlindBet(hasSeenCards: boolean): boolean {
  return !hasSeenCards;
}

function jokerMeldsFor(cards: Card[], jokerRank: Rank): Meld[] {
  const melds: Meld[] = [];
  const add = (indexes: number[], pureSequence: boolean) => melds.push({ indexes: [...indexes], pureSequence });
  const isSequence = (group: Card[], wildRank?: Rank): boolean => {
    const naturalCards = group.filter((card) => card.rank !== wildRank);
    if (new Set(naturalCards.map((card) => card.suit)).size > 1) return false;
    const cardValues = naturalCards.map((card) => card.rank);
    for (const aceLow of [false, true]) {
      const values = cardValues.map((rank) => aceLow && rank === 14 ? 1 : rank);
      if (new Set(values).size !== values.length) continue;
      for (let start = 1; start <= 14 - group.length + 1; start++) {
        if (values.every((rank) => rank >= start && rank < start + group.length)) return true;
      }
    }
    return false;
  };
  const isSet = (group: Card[]): boolean => {
    if (group.length > 4) return false;
    const naturalCards = group.filter((card) => card.rank !== jokerRank);
    return new Set(naturalCards.map((card) => card.rank)).size <= 1 &&
      new Set(naturalCards.map((card) => card.suit)).size === naturalCards.length;
  };
  const inspect = (indexes: number[]) => {
    const group = indexes.map((index) => cards[index]!);
    if (group.length < 3) return;
    const hasWildcards = group.some((card) => card.rank === jokerRank);
    const pureSequence = !hasWildcards && isSequence(group);
    if (pureSequence || isSequence(group, jokerRank) || isSet(group)) add(indexes, pureSequence);
  };
  const enumerate = (start: number, indexes: number[]) => {
    inspect(indexes);
    for (let index = start; index < cards.length; index++) {
      indexes.push(index);
      enumerate(index + 1, indexes);
      indexes.pop();
    }
  };
  enumerate(0, []);
  return melds;
}

function meldsFor(cards: Card[]): Meld[] {
  const melds: Meld[] = [];
  const add = (indexes: number[], pureSequence: boolean) => {
    if (indexes.length >= 3) melds.push({ indexes, pureSequence });
  };

  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      for (let k = j + 1; k < cards.length; k++) {
        const group = [i, j, k];
        const selected = group.map((index) => cards[index]!);
        if (selected.every((card) => card.rank === selected[0]!.rank)) {
          add(group, false);
          for (let l = k + 1; l < cards.length; l++) {
            if (cards[l]!.rank === selected[0]!.rank) add([...group, l], false);
          }
        }
      }
    }

    for (let end = i + 2; end < cards.length; end++) {
      const indexes = Array.from({ length: end - i + 1 }, (_, n) => i + n);
      const selected = indexes.map((index) => cards[index]!);
      if (selected.every((card) => card.suit === selected[0]!.suit)) {
        const values = selected.map((card) => card.rank).sort((a, b) => a - b);
        const consecutive = values.every((rank, index) => index === 0 || rank === values[index - 1]! + 1);
        const aceLow = values.join(",") === "2,3,14";
        const aceHigh = values[values.length - 1] === 14 &&
          values.slice(0, -1).every((rank, index) => rank === values[index + 1]! - 1);
        if (consecutive || aceLow || aceHigh) add(indexes, true);
      }
    }
  }
  for (const suit of suits) {
    const two = cards.flatMap((card, index) => card.suit === suit && card.rank === 2 ? [index] : []);
    const three = cards.flatMap((card, index) => card.suit === suit && card.rank === 3 ? [index] : []);
    const ace = cards.flatMap((card, index) => card.suit === suit && card.rank === 14 ? [index] : []);
    for (const i of two) for (const j of three) for (const k of ace) add([i, j, k], true);
  }
  return melds;
}

export function isValidRummyHand(hand: Card[], jokerRank?: Rank): boolean {
  if (hand.length !== 13) return false;
  const suitOrder: Suit[] = ["clubs", "diamonds", "hearts", "spades"];
  const orderedHand = [...hand].sort((a, b) =>
    suitOrder.indexOf(a.suit) - suitOrder.indexOf(b.suit) || a.rank - b.rank,
  );
  const allMelds = jokerRank === undefined
    ? meldsFor(orderedHand)
    : jokerMeldsFor(orderedHand, jokerRank);
  const meldsByCard = orderedHand.map((_, index) =>
    allMelds.filter((meld) => meld.indexes.includes(index)),
  );
  const used = new Set<number>();
  const search = (hasPureSequence: boolean): boolean => {
    if (used.size === hand.length) return hasPureSequence;
    let firstUnused = 0;
    while (used.has(firstUnused)) firstUnused++;
    for (const meld of meldsByCard[firstUnused]!) {
      if (meld.indexes.some((index) => used.has(index))) continue;
      meld.indexes.forEach((index) => used.add(index));
      if (search(hasPureSequence || meld.pureSequence)) return true;
      meld.indexes.forEach((index) => used.delete(index));
    }
    return false;
  };
  return search(false);
}

type HandScore = [number, number, number, number, number];

function sequenceHigh(cards: Card[]): number | undefined {
  const values = cards.map((card) => card.rank).sort((a, b) => a - b);
  if (new Set(values).size !== 3) return undefined;
  if (values.join(",") === "2,3,14") return 3;
  if (values[2] === values[1]! + 1 && values[1] === values[0]! + 1) return values[2]!;
  return undefined;
}

export function teenPattiScore(hand: Card[]): HandScore {
  const values = hand.map((card) => card.rank).sort((a, b) => b - a);
  const sameSuit = hand.every((card) => card.suit === hand[0]!.suit);
  const triplet = values[0] === values[2];
  const pair = values[0] === values[1] || values[1] === values[2];
  const straight = sequenceHigh(hand);

  if (triplet) return [6, values[0]!, 0, 0, 0];
  if (sameSuit && straight !== undefined) return [5, straight, 0, 0, 0];
  if (straight !== undefined) return [4, straight, 0, 0, 0];
  if (sameSuit) return [3, values[0]!, values[1]!, values[2]!, 0];
  if (pair) {
    const pairRank = values[0] === values[1] ? values[0]! : values[1]!;
    const kicker = values[0] === values[1] ? values[2]! : values[0]!;
    return [2, pairRank, kicker, 0, 0];
  }
  return [1, values[0]!, values[1]!, values[2]!, 0];
}

export function compareTeenPattiHands(left: Card[], right: Card[]): number {
  const leftScore = teenPattiScore(left);
  const rightScore = teenPattiScore(right);
  for (let i = 0; i < leftScore.length; i++) {
    if (leftScore[i] !== rightScore[i]) return leftScore[i]! - rightScore[i]!;
  }
  return 0;
}
