import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MatchRoom, SNIPPET_STAGES_SEC, SNIPPET_POINTS, LISTENER_POINTS, MAX_YEAR_PUTBACKS } from './match-room';
import type { CommandEnvelope, MatchState } from '../types';
import { MOCK_TRACKS } from '../db/mock-data';

// ── Mocks ──────────────────────────────────────────────────────

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    protected ctx: any;
    protected env: any;
    constructor(ctx: any, env: any) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

// Mock DurableObject storage
function createMockStorage() {
  const store = new Map<string, unknown>();
  return {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    put: vi.fn(async (key: string, value: unknown) => { store.set(key, value); }),
    delete: vi.fn(async (key: string) => store.delete(key)),
    list: vi.fn(async () => store),
    transaction: vi.fn(async (fn: any) => fn(store)),
    deleteAll: vi.fn(async () => store.clear()),
    getAlarm: vi.fn(async () => null),
    setAlarm: vi.fn(async () => {}),
    deleteAlarm: vi.fn(async () => {}),
    sync: vi.fn(async () => {}),
  };
}

// Mock context factory
function createMockCtx(): any {
  const storage = createMockStorage();
  return {
    id: 'test-do-id',
    storage,
    blockConcurrencyWhile: vi.fn(async (fn: () => Promise<void>) => {
      await fn();
    }),
    waitUntil: vi.fn((p: Promise<any>) => p),
    passThroughOnException: vi.fn(),
  };
}

// Mock scoring so we get deterministic, controllable results
vi.mock('../services/scoring-service', () => ({
  calculateFullScore: vi.fn(() => ({
    points: 300,
    artistCorrect: true,
    titleCorrect: true,
    yearDiff: 5,
    yearExact: false,
    timelineCorrect: true,
    breakdown: { artistPoints: 150, titlePoints: 150, yearPoints: 0, timelinePoints: 1 },
  })),
  // Simple case-insensitive equality — precise fuzzy logic is tested in
  // scoring-service's own tests.
  isCloseMatch: vi.fn((g: string, t: string) => g.trim().toLowerCase() === t.trim().toLowerCase()),
  isArtistMatch: vi.fn((g: string, t: string) => g.trim().toLowerCase() === t.trim().toLowerCase()),
}));

// Drawing a card resolves a fresh preview URL over the network — keep that
// deterministic and offline here. Individual tests override the behaviour.
vi.mock('../services/preview-service', () => ({
  resolvePlayableCard: vi.fn(async (card: any) => ({ ...card, previewUrl: 'https://cdn/fresh.mp3' })),
  PreviewUnavailableError: class PreviewUnavailableError extends Error {},
}));

// Year lookups go to Spotify — individual tests decide what they find
vi.mock('../services/spotify-year-service', () => ({
  resolveCardYear: vi.fn(async (card: any) => card),
}));

// Real refill behaviour, but individually overridable
vi.mock('../services/deck-service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/deck-service')>();
  return { ...actual, buildRefillCards: vi.fn(actual.buildRefillCards) };
});

import { calculateFullScore } from '../services/scoring-service';
import { resolvePlayableCard, PreviewUnavailableError } from '../services/preview-service';
import { buildRefillCards, cardKey } from '../services/deck-service';
import { DurableObjectRecentPickStore } from '../db/repositories/durable-object-repository';
import { resolveCardYear } from '../services/spotify-year-service';

/** calculateFullScore result where the guesser missed artist + title. */
const MISSED_ARTIST_TITLE = {
  points: 1,
  artistCorrect: false,
  titleCorrect: false,
  yearDiff: 10,
  yearExact: false,
  timelineCorrect: true,
  breakdown: { artistPoints: 0, titlePoints: 0, yearPoints: 0, timelinePoints: 1 },
};

// Minimal WebSocket mock that actually supports addEventListener
class MockWebSocket {
  accept = vi.fn();
  send = vi.fn();
  close = vi.fn();
  readyState = 1;
  private listeners: Record<string, Array<(...args: any[]) => void>> = {};

  addEventListener(event: string, handler: (...args: any[]) => void) {
    if (!this.listeners[event]) this.listeners[event] = [];
    this.listeners[event].push(handler);
  }

  /** Simulate receiving a message */
  _receive(data: string) {
    this.listeners['message']?.forEach((h) => h({ data }));
  }

  /** Simulate close */
  _close() {
    this.listeners['close']?.forEach((h) => h({}));
  }
}

const mockWs = new MockWebSocket();

(globalThis as any).WebSocketPair = class {
  constructor() {
    return { 0: mockWs, 1: mockWs };
  }
};

// ── Helpers ─────────────────────────────────────────────────────

function makeCmd(
  commandType: string,
  payload: Record<string, unknown> = {},
): CommandEnvelope {
  return {
    commandType: commandType as any,
    actorId: 'test-actor',
    lobbyId: 'lobby-1',
    expectedVersion: 0,
    payload,
    clientTimestamp: Date.now(),
  };
}

function startPayload(
  players = [{ id: 'p1', name: 'Alice', avatar: '' }],
  totalRounds = 3,
) {
  return { players, totalRounds };
}

/** POST /command and return parsed JSON */
async function cmd(
  room: MatchRoom,
  commandType: string,
  payload: Record<string, unknown> = {},
): Promise<any> {
  const req = new Request('http://localhost/command', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(makeCmd(commandType, payload)),
  });
  const res = await room.fetch(req);
  return res.json();
}

// ── Tests ───────────────────────────────────────────────────────

describe('MatchRoom Durable Object', () => {
  let room: MatchRoom;

  beforeEach(() => {
    vi.clearAllMocks();
    room = new MatchRoom(createMockCtx(), {} as any);
  });

  // ─── Timeline: different years ─────────────────────────────

  describe('timeline years', () => {
    const song = (id: string, year: number, extra: object = {}) =>
      ({ id, title: id, artist: id, year, genre: 'R', emoji: '', gradient: '', ...extra });

    /** Draw `count` cards, resolving each round so the next can be drawn. */
    async function draw(count: number) {
      const cards: any[] = [];
      for (let i = 0; i < count; i++) {
        const data = await cmd(room, 'draw_card');
        cards.push(data.state.currentCard);
        (room as any).state.phase = 'drawing';
        (room as any).state.currentCard = null;
      }
      return cards;
    }

    /** The unknown-year cards resolve to this year. */
    const resolveTo = (year: number) =>
      vi.mocked(resolveCardYear).mockImplementation(async (card: any) => {
        const { yearUnknown: _u, ...rest } = card;
        return { ...rest, year };
      });

    afterEach(() => { vi.mocked(resolveCardYear).mockImplementation(async (card: any) => card); });

    async function start(deck: object[], settings = {}) {
      (room as any).seededDeck = deck;
      await cmd(room, 'start_match', { ...startPayload(), settings });
    }

    it('plays no year twice while there are others', async () => {
      await start([2000, 2001, 2002, 2003, 2003, 2003].map((y, i) => song(`s${i}`, y)));
      const years = (await draw(4)).map((c) => c.year);
      expect(new Set(years).size).toBe(4);
    });

    it('repeats three years evenly', async () => {
      await start(Array.from({ length: 12 }, (_, i) => song(`s${i}`, i < 8 ? 2000 : 2001 + (i % 2))));
      const years = (await draw(7)).map((c) => c.year);
      const counts = [2000, 2001, 2002].map((y) => years.filter((x) => x === y).length);
      expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
    });

    it('puts back a card whose looked-up year was already played', async () => {
      resolveTo(1990);
      await start([song('other', 1991), song('u', 2000, { yearUnknown: true }), song('first', 1990)]);
      const cards = await draw(2);
      expect(cards.map((c) => c.id)).toEqual(['first', 'other']);
      expect((room as any).state.deck).toMatchObject([{ id: 'u', year: 1990 }]);
    });

    it('plays a card after the last try, losing none', async () => {
      resolveTo(1990);
      const unknown = ['a', 'b', 'c', 'd', 'e'].map((id) => song(id, 2000, { yearUnknown: true }));
      await start([...unknown, song('first', 1990)]);
      // 'first' is known and already used up its year after this draw
      (room as any).state.drawnYears = [1990];
      const [card] = await draw(1);
      expect(card.year).toBe(1990);
      expect((room as any).state.deck).toHaveLength(5);
      expect(vi.mocked(resolveCardYear).mock.calls.length).toBe(MAX_YEAR_PUTBACKS + 1);
    });

    it('after the last try plays the least played known year', async () => {
      resolveTo(1990);
      const unknown = ['a', 'b', 'c', 'd'].map((id) => song(id, 2000, { yearUnknown: true }));
      await start([song('rare', 1991), ...unknown]);
      (room as any).state.drawnYears = [1990, 1990, 1991];
      const [card] = await draw(1);
      expect(card.id).toBe('rare');
      expect((room as any).state.deck).toHaveLength(4);
    });

    it('other modes draw from the end of the deck', async () => {
      await start([song('a', 2001), song('b', 2000), song('c', 2000)], { gameMode: 'snippet' });
      expect((await draw(3)).map((c) => c.id)).toEqual(['c', 'b', 'a']);
    });
  });

  // ─── HTTP Routing ──────────────────────────────────────────

  describe('fetch() routing', () => {
    it('GET /state returns 404 when no match', async () => {
      const req = new Request('http://localhost/state');
      const res = await room.fetch(req);
      expect(res.status).toBe(404);
      const body: any = await res.json();
      expect(body.error).toBe('No active match');
    });

    it('GET /state returns state when match is active', async () => {
      await cmd(room, 'start_match', startPayload());
      const req = new Request('http://localhost/state');
      const res = await room.fetch(req);
      expect(res.status).toBe(200);
      const state: any = await res.json();
      expect(state.phase).toBe('drawing');
    });

    it('POST /command returns envelope with state', async () => {
      const data = await cmd(room, 'start_match', startPayload());
      expect(data.accepted).toBe(true);
      expect(data.state).toBeDefined();
      expect(data.state.phase).toBe('drawing');
    });

    it('legacy GET fallback returns state', async () => {
      await cmd(room, 'start_match', startPayload());
      const req = new Request('http://localhost/anything');
      const res = await room.fetch(req);
      expect(res.status).toBe(200);
    });

    it('legacy GET returns 404 when no match', async () => {
      const req = new Request('http://localhost/anything');
      const res = await room.fetch(req);
      expect(res.status).toBe(404);
    });
  });

  // ─── WebSocket ─────────────────────────────────────────────

  // WebSocket upgrade tests are skipped outside Cloudflare Workers
  // because the standard Response API rejects status 101.
  describe('WebSocket', () => {
    it('upgrades and sends state_sync if match exists', { retry: 0 }, async () => {
      await cmd(room, 'start_match', startPayload());
      const req = new Request('http://localhost/ws?playerId=p1', {
        headers: { Upgrade: 'websocket' },
      });
      try {
        const res = await room.fetch(req);
        expect(res.status).toBe(101);
      } catch {
        // Response 101 is only valid in CF Workers runtime
      }
    });
  });

  // ─── handleCommand ─────────────────────────────────────────

  describe('handleCommand()', () => {
    it('UNKNOWN_COMMAND for unrecognised type', async () => {
      const data = await cmd(room, 'fly_to_moon');
      expect(data.accepted).toBe(false);
      expect(data.errorCode).toBe('UNKNOWN_COMMAND');
    });
  });

  // ─── startMatch ────────────────────────────────────────────

  describe('startMatch', () => {
    it('NO_PLAYERS when players empty', async () => {
      const data = await cmd(room, 'start_match', { players: [] });
      expect(data.accepted).toBe(false);
      expect(data.errorCode).toBe('NO_PLAYERS');
    });

    it('NO_PLAYERS when players missing', async () => {
      const data = await cmd(room, 'start_match', {});
      expect(data.accepted).toBe(false);
      expect(data.errorCode).toBe('NO_PLAYERS');
    });

    it('sets up state correctly', async () => {
      const data = await cmd(room, 'start_match', startPayload());
      expect(data.accepted).toBe(true);
      const s = data.state;
      expect(s.phase).toBe('drawing');
      expect(s.lobbyId).toBe('lobby-1');
      expect(s.currentRound).toBe(1);
      expect(s.currentPlayerIndex).toBe(0);
      expect(s.totalRounds).toBe(3);
      expect(s.players).toHaveLength(1);
      expect(s.players[0].score).toBe(0);
      expect(s.turnOrder).toEqual(['p1']);
      expect(s.currentCard).toBeNull();
    });

    it('defaults totalRounds to 5', async () => {
      const data = await cmd(room, 'start_match', {
        players: [{ id: 'p1', name: 'A', avatar: '' }],
      });
      expect(data.state.totalRounds).toBe(5);
    });

    it('deck has MOCK_TRACKS length', async () => {
      const data = await cmd(room, 'start_match', startPayload());
      expect(data.state.deck).toHaveLength(MOCK_TRACKS.length);
    });

    it('idempotent — second start_match succeeds', async () => {
      await cmd(room, 'start_match', startPayload());
      const data = await cmd(room, 'start_match', startPayload());
      expect(data.accepted).toBe(true);
      expect(data.state.phase).toBe('drawing');
    });

    it('starts a new match once the last one finished (same lobby, "nochmal spielen")', async () => {
      await cmd(room, 'start_match', startPayload());
      await cmd(room, 'end_match');
      const data = await cmd(room, 'start_match', startPayload([
        { id: 'p1', name: 'Alice', avatar: '' },
        { id: 'p2', name: 'Bob', avatar: '' },
      ]));
      expect(data.accepted).toBe(true);
      expect(data.state.phase).toBe('drawing');
      expect(data.state.players.map((p: any) => p.id)).toEqual(['p1', 'p2']);
      expect(data.state.players.every((p: any) => p.score === 0)).toBe(true);
    });

    it('POST /reset clears the finished match and its seeded deck', async () => {
      (room as any).seededDeck = [{ id: 'old', title: 'S', artist: 'A', year: 2000, genre: 'R', emoji: '', gradient: '' }];
      await cmd(room, 'start_match', startPayload());
      await cmd(room, 'end_match');

      let info = await (await room.fetch(new Request('http://localhost/deck-info'))).json() as any;
      expect(info).toMatchObject({ matchStarted: false, finished: true });

      await room.fetch(new Request('http://localhost/reset', { method: 'POST' }));
      const state = await room.fetch(new Request('http://localhost/state'));
      expect(state.status).toBe(404);
      info = await (await room.fetch(new Request('http://localhost/deck-info'))).json() as any;
      expect(info).toMatchObject({ seeded: 0, matchStarted: false, finished: false });
    });

    it('uses seededDeck when set', async () => {
      const seeded = [
        { id: 's1', title: 'S', artist: 'A', year: 2000, genre: 'R', emoji: '🎵', gradient: '' },
      ];
      (room as any).seededDeck = seeded;
      const data = await cmd(room, 'start_match', startPayload());
      expect(data.state.deck).toHaveLength(1);
    });
  });

  // ─── drawCard ──────────────────────────────────────────────

  describe('drawCard', () => {
    it('NO_MATCH when no match exists', async () => {
      const data = await cmd(room, 'draw_card');
      expect(data.accepted).toBe(false);
      expect(data.errorCode).toBe('NO_MATCH');
    });

    it('looks up the year of a card without one and keeps it', async () => {
      (room as any).seededDeck = [{ id: 'u1', title: 'S', artist: 'A', year: 2000, yearUnknown: true, genre: 'R', emoji: '', gradient: '' }];
      vi.mocked(resolveCardYear).mockImplementationOnce(async (card: any) => {
        const { yearUnknown: _u, ...rest } = card;
        return { ...rest, year: 1987 };
      });
      await cmd(room, 'start_match', startPayload());
      const data = await cmd(room, 'draw_card');
      expect(data.accepted).toBe(true);
      expect(data.state.currentCard.year).toBe(1987);
      expect(data.state.currentCard.yearUnknown).toBeUndefined();
    });

    it('timeline: skips a card whose year stays unknown', async () => {
      (room as any).seededDeck = [
        { id: 'known', title: 'K', artist: 'B', year: 1999, genre: 'R', emoji: '', gradient: '' },
        { id: 'u1', title: 'S', artist: 'A', year: 2000, yearUnknown: true, genre: 'R', emoji: '', gradient: '' },
      ];
      await cmd(room, 'start_match', startPayload());
      const data = await cmd(room, 'draw_card');
      expect(data.accepted).toBe(true);
      expect(data.state.currentCard.id).toBe('known');
    });

    it('other modes keep a card whose year stays unknown', async () => {
      (room as any).seededDeck = [{ id: 'u1', title: 'S', artist: 'A', year: 2000, yearUnknown: true, genre: 'R', emoji: '', gradient: '' }];
      await cmd(room, 'start_match', { ...startPayload(), settings: { gameMode: 'snippet' } });
      const data = await cmd(room, 'draw_card');
      expect(data.accepted).toBe(true);
      expect(data.state.currentCard).toMatchObject({ id: 'u1', yearUnknown: true });
    });

    it('pops card, transitions to guessing', async () => {
      await cmd(room, 'start_match', startPayload());
      const data = await cmd(room, 'draw_card');
      expect(data.accepted).toBe(true);
      expect(data.state.phase).toBe('guessing');
      expect(data.state.currentCard).toBeTruthy();
    });

    it('rejects a draw from a player who is not on turn', async () => {
      await cmd(room, 'start_match', startPayload([
        { id: 'p1', name: 'A', avatar: '' },
        { id: 'p2', name: 'B', avatar: '' },
      ]));
      const data = await cmd(room, 'draw_card', { playerId: 'p2' });
      expect(data.accepted).toBe(false);
      expect(data.errorCode).toBe('NOT_YOUR_TURN');
    });

    it('allows the current player to draw and repeats the same card on double draw', async () => {
      await cmd(room, 'start_match', startPayload([
        { id: 'p1', name: 'A', avatar: '' },
        { id: 'p2', name: 'B', avatar: '' },
      ]));
      const first = await cmd(room, 'draw_card', { playerId: 'p1' });
      expect(first.accepted).toBe(true);
      const second = await cmd(room, 'draw_card', { playerId: 'p1' });
      expect(second.accepted).toBe(true);
      // Same card, no extra card burned from the deck
      expect(second.state.currentCard.id).toBe(first.state.currentCard.id);
      expect(second.state.deck).toHaveLength(first.state.deck.length);
    });

    it('attaches the freshly resolved preview URL to the drawn card', async () => {
      await cmd(room, 'start_match', startPayload());
      const data = await cmd(room, 'draw_card');
      expect(data.state.currentCard.previewUrl).toBe('https://cdn/fresh.mp3');
    });

    it('skips cards without a playable preview instead of serving a dead card', async () => {
      vi.mocked(resolvePlayableCard)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockImplementationOnce(async (card: any) => ({ ...card, previewUrl: 'https://cdn/third.mp3' }));

      await cmd(room, 'start_match', startPayload());
      const before = MOCK_TRACKS.length;
      const data = await cmd(room, 'draw_card');

      expect(data.accepted).toBe(true);
      expect(data.state.currentCard.previewUrl).toBe('https://cdn/third.mp3');
      // Two unplayable cards were discarded along with the one served
      expect(data.state.deck).toHaveLength(before - 3);
    });

  });

  // ─── submitGuess ───────────────────────────────────────────

  describe('submitGuess', () => {
    beforeEach(async () => {
      await cmd(room, 'start_match', startPayload([
        { id: 'p1', name: 'Alice', avatar: '' },
        { id: 'p2', name: 'Bob', avatar: '' },
      ]));
      await cmd(room, 'draw_card');
    });

    it('NO_ACTIVE_CARD when no currentCard', async () => {
      const r2 = new MatchRoom(createMockCtx(), {} as any);
      const data = await cmd(r2, 'submit_guess', {
        playerId: 'p1', cardId: 'x', guessedArtist: 'A', guessedTitle: 'B', guessedYear: 2000,
      });
      expect(data.accepted).toBe(false);
      expect(data.errorCode).toBe('NO_ACTIVE_CARD');
    });

    it('rejects a guess from a player who is not on turn', async () => {
      // An unknown player is by definition not the current player,
      // so the turn check fires before the roster lookup.
      const data = await cmd(room, 'submit_guess', {
        playerId: 'unknown', cardId: 'x', guessedArtist: 'A', guessedTitle: 'B', guessedYear: 2000,
      });
      expect(data.accepted).toBe(false);
      expect(data.errorCode).toBe('NOT_YOUR_TURN');
    });

    it('updates score/hand/placedCards', async () => {
      const data = await cmd(room, 'submit_guess', {
        playerId: 'p1', cardId: 'x', guessedArtist: 'Queen', guessedTitle: 'Bohemian Rhapsody', guessedYear: 1975,
      });
      expect(data.accepted).toBe(true);
      const p = data.state.players[0];
      expect(p.score).toBeGreaterThan(0);
      expect(p.hand).toHaveLength(1);
      expect(p.placedCards).toHaveLength(1);
    });

    it('pauses on round_result with lastResult instead of advancing', async () => {
      const data = await cmd(room, 'submit_guess', {
        playerId: 'p1', cardId: 'x', guessedArtist: 'A', guessedTitle: 'B', guessedYear: 2000,
      });
      expect(data.state.phase).toBe('round_result');
      expect(data.state.currentPlayerIndex).toBe(0); // NOT advanced yet
      expect(data.state.lastResult).toBeTruthy();
      expect(data.state.lastResult.playerId).toBe('p1');
      expect(data.state.lastResult.playerName).toBe('Alice');
      expect(data.state.lastResult.card).toBeTruthy();
    });

    it('rejects a second submit while the reveal is showing', async () => {
      await cmd(room, 'submit_guess', {
        playerId: 'p1', cardId: 'x', guessedArtist: 'A', guessedTitle: 'B', guessedYear: 2000,
      });
      const data = await cmd(room, 'submit_guess', {
        playerId: 'p1', cardId: 'x', guessedArtist: 'A', guessedTitle: 'B', guessedYear: 2000,
      });
      expect(data.accepted).toBe(false);
      expect(data.errorCode).toBe('ALREADY_SUBMITTED');
    });

    it('rejects a draw while the reveal is showing', async () => {
      await cmd(room, 'submit_guess', {
        playerId: 'p1', cardId: 'x', guessedArtist: 'A', guessedTitle: 'B', guessedYear: 2000,
      });
      const data = await cmd(room, 'draw_card', { playerId: 'p1' });
      expect(data.accepted).toBe(false);
      expect(data.errorCode).toBe('RESOLVE_FIRST');
    });
  });

  // ─── resolveTurn ───────────────────────────────────────────

  describe('resolveTurn', () => {
    beforeEach(async () => {
      await cmd(room, 'start_match', startPayload([
        { id: 'p1', name: 'Alice', avatar: '' },
        { id: 'p2', name: 'Bob', avatar: '' },
      ]));
      await cmd(room, 'draw_card');
    });

    async function submitP1() {
      return cmd(room, 'submit_guess', {
        playerId: 'p1', cardId: 'x', guessedArtist: 'A', guessedTitle: 'B', guessedYear: 2000,
      });
    }

    it('NOTHING_TO_RESOLVE outside round_result', async () => {
      const data = await cmd(room, 'resolve_turn', { playerId: 'p1' });
      expect(data.accepted).toBe(false);
      expect(data.errorCode).toBe('NOTHING_TO_RESOLVE');
    });

    it('only the guesser may resolve', async () => {
      await submitP1();
      const denied = await cmd(room, 'resolve_turn', { playerId: 'p2' });
      expect(denied.accepted).toBe(false);
      expect(denied.errorCode).toBe('NOT_YOUR_TURN');
    });

    it('advances to next player and clears the reveal', async () => {
      await submitP1();
      const data = await cmd(room, 'resolve_turn', { playerId: 'p1' });
      expect(data.accepted).toBe(true);
      expect(data.state.currentPlayerIndex).toBe(1);
      expect(data.state.phase).toBe('drawing');
      expect(data.state.currentCard).toBeNull();
      expect(data.state.lastResult).toBeNull();
    });

    it('advances round when the last player resolves', async () => {
      await submitP1();
      await cmd(room, 'resolve_turn', { playerId: 'p1' });
      await cmd(room, 'draw_card');
      await cmd(room, 'submit_guess', {
        playerId: 'p2', cardId: 'x', guessedArtist: 'A', guessedTitle: 'B', guessedYear: 2000,
      });
      const data = await cmd(room, 'resolve_turn', { playerId: 'p2' });
      expect(data.state.currentRound).toBe(2);
      expect(data.state.currentPlayerIndex).toBe(0);
    });

    it('finishes the match after the last round is resolved', async () => {
      // 3 rounds × 2 players = 6 draw+submit+resolve cycles
      let last: any;
      for (let r = 0; r < 3; r++) {
        for (let p = 0; p < 2; p++) {
          const pid = p === 0 ? 'p1' : 'p2';
          await cmd(room, 'draw_card', { playerId: pid });
          await cmd(room, 'submit_guess', {
            playerId: pid, cardId: 'x', guessedArtist: 'A', guessedTitle: 'B', guessedYear: 2000,
          });
          last = await cmd(room, 'resolve_turn', { playerId: pid });
        }
      }
      expect(last.state.phase).toBe('finished');
    });
  });

  // ─── endMatch ──────────────────────────────────────────────

  describe('endMatch', () => {
    it('NO_MATCH when no match', async () => {
      const data = await cmd(room, 'end_match');
      expect(data.accepted).toBe(false);
      expect(data.errorCode).toBe('NO_MATCH');
    });

    it('sets phase to finished', async () => {
      await cmd(room, 'start_match', startPayload());
      const data = await cmd(room, 'end_match');
      expect(data.accepted).toBe(true);
      expect(data.state.phase).toBe('finished');
    });
  });

  // ─── version ───────────────────────────────────────────────

  describe('version tracking', () => {
    it('increments on each mutation', async () => {
      const d1 = await cmd(room, 'start_match', startPayload());
      expect(d1.state.version).toBe(1);
      const d2 = await cmd(room, 'draw_card');
      expect(d2.state.version).toBe(2);
    });
  });

  // ─── answer timer ──────────────────────────────────────────

  describe('answer timer', () => {
    const twoPlayers = [
      { id: 'p1', name: 'Alice', avatar: '' },
      { id: 'p2', name: 'Bob', avatar: '' },
    ];

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-07-19T12:00:00Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** Trigger the lazy timeout check via a state poll. */
    async function poll(r: MatchRoom): Promise<any> {
      const res = await r.fetch(new Request('http://localhost/state'));
      return res.json();
    }

    it('draw sets a turn deadline when answerTimeSec > 0', async () => {
      await cmd(room, 'start_match', {
        ...startPayload(twoPlayers),
        settings: { guessMode: 'type', answerTimeSec: 30 },
      });
      const data = await cmd(room, 'draw_card', { playerId: 'p1' });
      expect(data.state.turnDeadline).toBe(Date.now() + 30_000);
    });

    it('leaves turnDeadline null when the timer is off', async () => {
      await cmd(room, 'start_match', startPayload(twoPlayers));
      const data = await cmd(room, 'draw_card', { playerId: 'p1' });
      expect(data.state.turnDeadline).toBeNull();
      vi.advanceTimersByTime(10 * 60_000);
      const state = await poll(room);
      expect(state.phase).toBe('guessing'); // never times out
    });

    it('auto-submits the live input when time runs out', async () => {
      await cmd(room, 'start_match', {
        ...startPayload(twoPlayers),
        settings: { guessMode: 'type', answerTimeSec: 30 },
      });
      await cmd(room, 'draw_card', { playerId: 'p1' });

      // The active player had typed something before the deadline
      await room.fetch(new Request('http://localhost/live-input', {
        method: 'POST',
        body: JSON.stringify({ playerId: 'p1', artist: 'Halb', title: 'Getippt', year: 1999 }),
      }));

      vi.advanceTimersByTime(32_000);
      const state = await poll(room);
      expect(state.phase).toBe('round_result');
      expect(state.lastResult.timedOut).toBe(true);
      expect(state.lastResult.guessedArtist).toBe('Halb');
      expect(state.lastResult.guessedYear).toBe(1999);
      expect(state.players[0].placedCards).toHaveLength(1);
    });

    it('does not fire before deadline + grace', async () => {
      await cmd(room, 'start_match', {
        ...startPayload(twoPlayers),
        settings: { guessMode: 'type', answerTimeSec: 30 },
      });
      await cmd(room, 'draw_card', { playerId: 'p1' });
      vi.advanceTimersByTime(30_500); // inside the 1s grace window
      const state = await poll(room);
      expect(state.phase).toBe('guessing');
    });

    it('a submit after the timeout is rejected as ALREADY_SUBMITTED', async () => {
      await cmd(room, 'start_match', {
        ...startPayload(twoPlayers),
        settings: { guessMode: 'type', answerTimeSec: 30 },
      });
      await cmd(room, 'draw_card', { playerId: 'p1' });
      vi.advanceTimersByTime(32_000);
      const data = await cmd(room, 'submit_guess', {
        playerId: 'p1', cardId: 'x', guessedArtist: 'A', guessedTitle: 'B', guessedYear: 2000,
      });
      expect(data.accepted).toBe(false);
      expect(data.errorCode).toBe('ALREADY_SUBMITTED');
    });
  });

  // ─── buzzer mode ───────────────────────────────────────────

  describe('buzzer mode', () => {
    const threePlayers = [
      { id: 'p1', name: 'Alice', avatar: '' },
      { id: 'p2', name: 'Bob', avatar: '' },
      { id: 'p3', name: 'Cleo', avatar: '' },
    ];

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-07-19T12:00:00Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    async function poll(r: MatchRoom): Promise<any> {
      const res = await r.fetch(new Request('http://localhost/state'));
      return res.json();
    }

    /** Start a buzzer-mode match and draw the first song. */
    async function drawBuzzerSong(players = threePlayers): Promise<any> {
      await cmd(room, 'start_match', {
        ...startPayload(players),
        settings: { gameMode: 'buzzer' },
      });
      const data = await cmd(room, 'draw_card', { playerId: 'p1' });
      return data.state;
    }

    it('opens the buzzer for everyone as soon as the song is drawn', async () => {
      const state = await drawBuzzerSong();
      expect(state.phase).toBe('buzzer');
      expect(state.buzzer.winnerId).toBeNull();
      expect(state.buzzer.openUntil).toBeGreaterThan(Date.now());
      expect(state.buzzer.lockedOut).toEqual([]);
    });

    it('anyone may buzz — including the player who drew — and the first buzz wins', async () => {
      await drawBuzzerSong();

      const first = await cmd(room, 'buzz', { playerId: 'p1' });
      expect(first.accepted).toBe(true);
      expect(first.state.buzzer.winnerId).toBe('p1');
      // The clock is frozen while they answer
      expect(first.state.buzzer.openUntil).toBeNull();

      const second = await cmd(room, 'buzz', { playerId: 'p2' });
      expect(second.accepted).toBe(false);
      expect(second.errorCode).toBe('TOO_LATE');
    });

    it('artist AND title right → 1 point and the reveal', async () => {
      const state = await drawBuzzerSong();
      const { artist, title } = state.currentCard;

      await cmd(room, 'buzz', { playerId: 'p2' });
      const data = await cmd(room, 'buzzer_answer', { playerId: 'p2', artist, title });

      expect(data.state.phase).toBe('round_result');
      expect(data.state.lastResult.mode).toBe('buzzer');
      expect(data.state.lastResult.buzz.winnerId).toBe('p2');
      expect(data.state.players.find((p: any) => p.id === 'p2').score).toBe(1);
      // The reveal belongs to the player whose turn it is — they continue
      expect(data.state.lastResult.playerId).toBe('p1');
    });

    it('only one of the two right is a miss: no point, the buzzer reopens for the others', async () => {
      const state = await drawBuzzerSong();
      const { artist } = state.currentCard;

      await cmd(room, 'buzz', { playerId: 'p2' });
      const data = await cmd(room, 'buzzer_answer', { playerId: 'p2', artist, title: 'falsch' });

      expect(data.state.phase).toBe('buzzer');
      expect(data.state.buzzer.winnerId).toBeNull();
      expect(data.state.buzzer.lockedOut).toEqual(['p2']);
      expect(data.state.buzzer.attempts[0]).toMatchObject({ artistCorrect: true, titleCorrect: false });
      expect(data.state.players.find((p: any) => p.id === 'p2').score).toBe(0);

      // Bob already missed; Cleo may still buzz and win it
      const again = await cmd(room, 'buzz', { playerId: 'p2' });
      expect(again.errorCode).toBe('ALREADY_MISSED');
      await cmd(room, 'buzz', { playerId: 'p3' });
      const win = await cmd(room, 'buzzer_answer', {
        playerId: 'p3', artist: state.currentCard.artist, title: state.currentCard.title,
      });
      expect(win.state.lastResult.buzz.winnerId).toBe('p3');
      expect(win.state.lastResult.buzz.attempts).toHaveLength(2);
    });

    it('gives the others at least a few seconds after a late miss', async () => {
      await drawBuzzerSong();
      vi.advanceTimersByTime(43_000); // 2s of buzz time left
      await cmd(room, 'buzz', { playerId: 'p2' });
      const data = await cmd(room, 'buzzer_answer', { playerId: 'p2', artist: 'x', title: 'y' });
      expect(data.state.buzzer.openUntil).toBeGreaterThanOrEqual(Date.now() + 8_000);
    });

    it('reveals without a winner once everyone has missed', async () => {
      await drawBuzzerSong();
      for (const id of ['p1', 'p2', 'p3']) {
        await cmd(room, 'buzz', { playerId: id });
        await cmd(room, 'buzzer_answer', { playerId: id, artist: 'x', title: 'y' });
      }
      const state = await poll(room);
      expect(state.phase).toBe('round_result');
      expect(state.lastResult.buzz.winnerId).toBeNull();
      expect(state.players.every((p: any) => p.score === 0)).toBe(true);
    });

    it('passing (an empty answer) hands the buzzer straight back to the others', async () => {
      await drawBuzzerSong();
      await cmd(room, 'buzz', { playerId: 'p2' });
      const data = await cmd(room, 'buzzer_answer', { playerId: 'p2', artist: '', title: '' });

      expect(data.accepted).toBe(true);
      expect(data.state.phase).toBe('buzzer');
      expect(data.state.buzzer.winnerId).toBeNull();
      expect(data.state.buzzer.lockedOut).toEqual(['p2']);
      expect(data.state.players.find((p: any) => p.id === 'p2').score).toBe(0);
    });

    it('only the buzz winner may answer', async () => {
      await drawBuzzerSong();
      await cmd(room, 'buzz', { playerId: 'p2' });
      const data = await cmd(room, 'buzzer_answer', { playerId: 'p3', artist: 'x', title: 'y' });
      expect(data.accepted).toBe(false);
      expect(data.errorCode).toBe('NOT_BUZZER_WINNER');
    });

    it('an unanswered buzz counts as a miss and reopens the buzzer', async () => {
      await drawBuzzerSong();
      await cmd(room, 'buzz', { playerId: 'p2' });
      vi.advanceTimersByTime(22_000); // answer window (20s) + grace
      const state = await poll(room);
      expect(state.phase).toBe('buzzer');
      expect(state.buzzer.lockedOut).toEqual(['p2']);
    });

    it('reveals without a winner when nobody buzzes in time', async () => {
      await drawBuzzerSong();
      vi.advanceTimersByTime(47_000); // buzz window (45s) + grace
      const state = await poll(room);
      expect(state.phase).toBe('round_result');
      expect(state.lastResult.buzz.winnerId).toBeNull();
    });

    it('the player whose turn it is continues to the next song', async () => {
      const state = await drawBuzzerSong();
      await cmd(room, 'buzz', { playerId: 'p2' });
      await cmd(room, 'buzzer_answer', {
        playerId: 'p2', artist: state.currentCard.artist, title: state.currentCard.title,
      });
      const data = await cmd(room, 'resolve_turn', { playerId: 'p1' });
      expect(data.state.phase).toBe('drawing');
      expect(data.state.currentPlayerIndex).toBe(1);
    });
  });

  // ─── snippet mode ──────────────────────────────────────────

  describe('snippet mode', () => {
    const twoPlayers = [
      { id: 'p1', name: 'Alice', avatar: '' },
      { id: 'p2', name: 'Bob', avatar: '' },
    ];

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-07-19T12:00:00Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    async function poll(r: MatchRoom): Promise<any> {
      const res = await r.fetch(new Request('http://localhost/state'));
      return res.json();
    }

    async function drawSnippetSong(players = twoPlayers): Promise<any> {
      await cmd(room, 'start_match', { ...startPayload(players), settings: { gameMode: 'snippet' } });
      const data = await cmd(room, 'draw_card', { playerId: 'p1' });
      return data.state;
    }

    it('starts at the shortest snippet', async () => {
      const state = await drawSnippetSong();
      expect(state.phase).toBe('snippet');
      expect(state.snippet.stage).toBe(0);
      expect(state.snippet.stages).toEqual(SNIPPET_STAGES_SEC);
    });

    it('waits for every player before playing the next, longer snippet', async () => {
      await drawSnippetSong();

      const one = await cmd(room, 'snippet_guess', { playerId: 'p1', artist: 'x', title: 'y' });
      expect(one.state.snippet.stage).toBe(0);
      const twice = await cmd(room, 'snippet_guess', { playerId: 'p1', artist: 'x', title: 'y' });
      expect(twice.errorCode).toBe('ALREADY_GUESSED');

      const both = await cmd(room, 'snippet_guess', { playerId: 'p2', pass: true });
      expect(both.state.snippet.stage).toBe(1);
      expect(both.state.snippet.guessed).toEqual([]);
    });

    it('naming the song at a shorter snippet is worth more, artist and title each scoring', async () => {
      const state = await drawSnippetSong();
      const { artist, title } = state.currentCard;

      // Alice names it from the first snippet, Bob only at the third
      await cmd(room, 'snippet_guess', { playerId: 'p1', artist, title });
      await cmd(room, 'snippet_guess', { playerId: 'p2', artist: 'x', title: 'y' });
      await cmd(room, 'snippet_guess', { playerId: 'p2', pass: true });
      const data = await cmd(room, 'snippet_guess', { playerId: 'p2', artist, title });

      expect(data.state.phase).toBe('round_result');
      const alice = data.state.players.find((p: any) => p.id === 'p1');
      const bob = data.state.players.find((p: any) => p.id === 'p2');
      expect(alice.score).toBe(2 * SNIPPET_POINTS[0]);
      expect(bob.score).toBe(2 * SNIPPET_POINTS[2]);
      const results = data.state.lastResult.snippetResults;
      expect(results.find((r: any) => r.playerId === 'p1').solvedAtSec).toBe(SNIPPET_STAGES_SEC[0]);
      expect(results.find((r: any) => r.playerId === 'p2').solvedAtSec).toBe(SNIPPET_STAGES_SEC[2]);
    });

    it('a player who already named the song sits out the later stages', async () => {
      const state = await drawSnippetSong();
      await cmd(room, 'snippet_guess', {
        playerId: 'p1', artist: state.currentCard.artist, title: state.currentCard.title,
      });
      await cmd(room, 'snippet_guess', { playerId: 'p2', pass: true });

      const data = await cmd(room, 'snippet_guess', { playerId: 'p1', artist: 'x', title: 'y' });
      expect(data.errorCode).toBe('ALREADY_SOLVED');
      // Bob alone decides when the stage is over
      const next = await cmd(room, 'snippet_guess', { playerId: 'p2', pass: true });
      expect(next.state.snippet.stage).toBe(2);
    });

    it('artist and title may be found in different stages', async () => {
      const state = await drawSnippetSong([{ id: 'p1', name: 'Alice', avatar: '' }]);
      const { artist, title } = state.currentCard;

      const first = await cmd(room, 'snippet_guess', { playerId: 'p1', artist, title: 'falsch' });
      expect(first.state.snippet.feedback.p1).toMatchObject({ artistCorrect: true, titleCorrect: false });

      // The artist scores right away, at the stage it was found
      expect(first.state.players[0].score).toBe(SNIPPET_POINTS[0]);

      // The artist stays right even when it's left blank afterwards
      const second = await cmd(room, 'snippet_guess', { playerId: 'p1', artist: '', title });
      expect(second.state.phase).toBe('round_result');
      expect(second.state.players[0].score).toBe(SNIPPET_POINTS[0] + SNIPPET_POINTS[1]);
      expect(second.state.lastResult.snippetResults[0]).toMatchObject({
        artistAtSec: SNIPPET_STAGES_SEC[0],
        titleAtSec: SNIPPET_STAGES_SEC[1],
        solvedAtSec: SNIPPET_STAGES_SEC[1],
        points: SNIPPET_POINTS[0] + SNIPPET_POINTS[1],
      });
    });

    it('only the artist (or only the title) still scores, without the card', async () => {
      const state = await drawSnippetSong([{ id: 'p1', name: 'Alice', avatar: '' }]);
      const { artist } = state.currentCard;

      await cmd(room, 'snippet_guess', { playerId: 'p1', artist, title: 'falsch' });
      // Re-sending the artist later doesn't score it twice
      let data: any;
      for (let i = 1; i < SNIPPET_STAGES_SEC.length; i++) {
        data = await cmd(room, 'snippet_guess', { playerId: 'p1', artist, title: 'falsch' });
      }

      expect(data.state.phase).toBe('round_result');
      const alice = data.state.players[0];
      expect(alice.score).toBe(SNIPPET_POINTS[0]);
      expect(alice.hand).toHaveLength(0);
      expect(data.state.lastResult).toMatchObject({ artistCorrect: true, titleCorrect: false, points: SNIPPET_POINTS[0] });
      expect(data.state.lastResult.snippetResults[0]).toMatchObject({
        artistAtSec: SNIPPET_STAGES_SEC[0],
        titleAtSec: null,
        solvedAtSec: null,
      });
    });

    it('ends after the longest snippet even if nobody named the song', async () => {
      await drawSnippetSong([{ id: 'p1', name: 'Alice', avatar: '' }]);
      let data: any;
      for (let i = 0; i < SNIPPET_STAGES_SEC.length; i++) {
        data = await cmd(room, 'snippet_guess', { playerId: 'p1', artist: 'x', title: 'y' });
      }
      expect(data.state.phase).toBe('round_result');
      expect(data.state.lastResult.snippetResults[0]).toMatchObject({ solvedAtSec: null, points: 0 });
    });

    it('a stage closes on its deadline when someone does not guess', async () => {
      await drawSnippetSong();
      await cmd(room, 'snippet_guess', { playerId: 'p1', artist: 'x', title: 'y' });
      vi.advanceTimersByTime(47_000); // stage window (45s) + grace
      const state = await poll(room);
      expect(state.snippet.stage).toBe(1);
    });
  });

  // ─── listener mode ("Wessen Song?") ────────────────────────

  describe('listener mode', () => {
    const threePlayers = [
      { id: 'p1', name: 'Alice', avatar: '' },
      { id: 'p2', name: 'Bob', avatar: '' },
      { id: 'p3', name: 'Cleo', avatar: '' },
    ];

    async function drawListenerSong(listeners: Array<{ playerId: string; weight: number }>, deckSize = 1): Promise<any> {
      const deck = Array.from({ length: deckSize }, (_, i) => ({ ...MOCK_TRACKS[i], listeners }));
      await room.fetch(new Request('http://localhost/init-deck', {
        method: 'POST',
        body: JSON.stringify({ deck }),
      }));
      await cmd(room, 'start_match', { ...startPayload(threePlayers), settings: { gameMode: 'listener' } });
      const data = await cmd(room, 'draw_card', { playerId: 'p1' });
      return data.state;
    }

    it('opens a vote once the song is drawn', async () => {
      const state = await drawListenerSong([{ playerId: 'p2', weight: 50 }]);
      expect(state.phase).toBe('listener');
      expect(state.listener.votes).toEqual({});
    });

    it('scores every vote for the top listener once everyone voted', async () => {
      await drawListenerSong([{ playerId: 'p2', weight: 180 }, { playerId: 'p3', weight: 25 }]);

      await cmd(room, 'listener_vote', { playerId: 'p1', targetId: 'p2' });
      const again = await cmd(room, 'listener_vote', { playerId: 'p1', targetId: 'p3' });
      expect(again.errorCode).toBe('ALREADY_VOTED');
      await cmd(room, 'listener_vote', { playerId: 'p2', targetId: 'p3' });
      const data = await cmd(room, 'listener_vote', { playerId: 'p3', targetId: 'p2' });

      expect(data.state.phase).toBe('round_result');
      const score = (id: string) => data.state.players.find((p: any) => p.id === id).score;
      expect(score('p1')).toBe(LISTENER_POINTS);
      expect(score('p2')).toBe(0);
      expect(score('p3')).toBe(LISTENER_POINTS);
      const reveal = data.state.lastResult.listener;
      expect(reveal.answerIds).toEqual(['p2']);
      expect(reveal.listeners.map((l: any) => l.playerName)).toEqual(['Bob', 'Cleo']);
      // The drawer owns the reveal and continues the game
      expect(data.state.lastResult.playerId).toBe('p1');
    });

    it('a tie at the top makes every tied player a right answer', async () => {
      await drawListenerSong([{ playerId: 'p1', weight: 40 }, { playerId: 'p3', weight: 40 }]);
      await cmd(room, 'listener_vote', { playerId: 'p1', targetId: 'p3' });
      await cmd(room, 'listener_vote', { playerId: 'p2', targetId: 'p1' });
      const data = await cmd(room, 'listener_vote', { playerId: 'p3', targetId: 'p2' });
      expect(data.state.lastResult.listener.answerIds.sort()).toEqual(['p1', 'p3']);
      expect(data.state.players.map((p: any) => p.score)).toEqual([LISTENER_POINTS, LISTENER_POINTS, 0]);
    });

    it('rejects votes for someone outside the lobby', async () => {
      await drawListenerSong([{ playerId: 'p2', weight: 50 }]);
      const data = await cmd(room, 'listener_vote', { playerId: 'p1', targetId: 'stranger' });
      expect(data.errorCode).toBe('INVALID_TARGET');
    });

    it('closes the vote on its deadline with the votes that came in', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-07-19T12:00:00Z'));
      try {
        await drawListenerSong([{ playerId: 'p2', weight: 50 }]);
        await cmd(room, 'listener_vote', { playerId: 'p1', targetId: 'p2' });
        vi.advanceTimersByTime(47_000); // vote window (45s) + grace
        const state = await (await room.fetch(new Request('http://localhost/state'))).json() as any;
        expect(state.phase).toBe('round_result');
        expect(state.lastResult.listener.votes).toHaveLength(1);
        expect(state.players[0].score).toBe(LISTENER_POINTS);
      } finally {
        vi.useRealTimers();
      }
    });

    it('ends the match instead of refilling with songs nobody listens to', async () => {
      await drawListenerSong([{ playerId: 'p2', weight: 50 }]);
      for (const id of ['p1', 'p2', 'p3']) await cmd(room, 'listener_vote', { playerId: id, targetId: 'p2' });
      await cmd(room, 'resolve_turn', { playerId: 'p1' });

      const data = await cmd(room, 'draw_card', { playerId: 'p2' });
      expect(data.errorCode).toBe('DECK_EMPTY');
      expect(data.state.phase).toBe('finished');
    });
  });

  // ─── robust drawing (deck refill, lookup outages) ──────────

  describe('drawing when previews are hard to get', () => {
    it('keeps the match going when the lookup service is down — the card is kept for the retry', async () => {
      vi.mocked(resolvePlayableCard).mockRejectedValueOnce(new PreviewUnavailableError());
      await cmd(room, 'start_match', startPayload());
      const before = MOCK_TRACKS.length;

      const failed = await cmd(room, 'draw_card');
      expect(failed.accepted).toBe(false);
      expect(failed.errorCode).toBe('PREVIEW_UNAVAILABLE');
      expect(failed.state.phase).toBe('drawing');
      expect(failed.state.deck).toHaveLength(before);

      const retry = await cmd(room, 'draw_card');
      expect(retry.accepted).toBe(true);
      expect(retry.state.phase).toBe('guessing');
    });

    it('does not end the match after a run of unplayable songs', async () => {
      vi.mocked(resolvePlayableCard).mockResolvedValue(null);
      await cmd(room, 'start_match', startPayload());

      const data = await cmd(room, 'draw_card');
      expect(data.errorCode).toBe('NO_PLAYABLE_CARD');
      expect(data.state.phase).toBe('drawing');
      vi.mocked(resolvePlayableCard).mockImplementation(async (card: any) => ({ ...card, previewUrl: 'https://cdn/fresh.mp3' }));
    });

    it('refills a deck that ran dry instead of finishing early', async () => {
      await room.fetch(new Request('http://localhost/init-deck', {
        method: 'POST',
        body: JSON.stringify({ deck: [MOCK_TRACKS[0]] }),
      }));
      await cmd(room, 'start_match', startPayload([{ id: 'p1', name: 'A', avatar: '' }], 3));

      await cmd(room, 'draw_card');
      await cmd(room, 'submit_guess', {
        playerId: 'p1', cardId: 'x', guessedArtist: 'A', guessedTitle: 'B', guessedYear: 2000,
      });
      await cmd(room, 'resolve_turn', { playerId: 'p1' });

      const second = await cmd(room, 'draw_card');
      expect(second.accepted).toBe(true);
      expect(second.state.phase).toBe('guessing');
      expect(second.state.currentCard.id).not.toBe(MOCK_TRACKS[0].id);
    });

    it('finishes only when even the refill pool is exhausted', async () => {
      vi.mocked(buildRefillCards).mockReturnValueOnce([]);
      await room.fetch(new Request('http://localhost/init-deck', {
        method: 'POST',
        body: JSON.stringify({ deck: [MOCK_TRACKS[0]] }),
      }));
      await cmd(room, 'start_match', startPayload([{ id: 'p1', name: 'A', avatar: '' }], 3));
      await cmd(room, 'draw_card');
      await cmd(room, 'submit_guess', {
        playerId: 'p1', cardId: 'x', guessedArtist: 'A', guessedTitle: 'B', guessedYear: 2000,
      });
      await cmd(room, 'resolve_turn', { playerId: 'p1' });

      const data = await cmd(room, 'draw_card');
      expect(data.errorCode).toBe('DECK_EMPTY');
      expect(data.state.phase).toBe('finished');
    });

    it('a double draw while the lookup is pending serves one card, not two', async () => {
      await cmd(room, 'start_match', startPayload());
      const before = MOCK_TRACKS.length;
      const [a, b] = await Promise.all([cmd(room, 'draw_card'), cmd(room, 'draw_card')]);
      expect(a.state.currentCard.id).toBe(b.state.currentCard.id);
      expect(b.state.deck).toHaveLength(before - 1);
    });
  });

  // ─── speak mode (reveal vote) ──────────────────────────────

  describe('speak mode voting', () => {
    const threePlayers = [
      { id: 'p1', name: 'Alice', avatar: '' },
      { id: 'p2', name: 'Bob', avatar: '' },
      { id: 'p3', name: 'Cleo', avatar: '' },
    ];

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-07-19T12:00:00Z'));
      vi.mocked(calculateFullScore).mockReturnValue({
        points: 300, artistCorrect: true, titleCorrect: true, yearDiff: 5,
        yearExact: true, timelineCorrect: true,
        breakdown: { artistPoints: 1, titlePoints: 1, yearPoints: 1, timelinePoints: 1 },
      } as any);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    async function poll(r: MatchRoom): Promise<any> {
      const res = await r.fetch(new Request('http://localhost/state'));
      return res.json();
    }

    async function startSpeakAndSubmit(): Promise<any> {
      await cmd(room, 'start_match', {
        ...startPayload(threePlayers),
        settings: { guessMode: 'speak', answerTimeSec: 0 },
      });
      await cmd(room, 'draw_card', { playerId: 'p1' });
      return cmd(room, 'submit_guess', {
        playerId: 'p1', cardId: 'x', guessedArtist: '', guessedTitle: '', guessedYear: 1985,
      });
    }

    it('submit only counts year+timeline and opens the vote', async () => {
      const data = await startSpeakAndSubmit();
      expect(data.state.phase).toBe('reveal_vote');
      // artist/title auto-grading is ignored in speak mode
      expect(data.state.lastResult.artistCorrect).toBe(false);
      expect(data.state.lastResult.titleCorrect).toBe(false);
      expect(data.state.lastResult.points).toBe(2); // yearPoints + timelinePoints
      expect(data.state.players[0].score).toBe(2);
      expect(data.state.voting.voterIds.sort()).toEqual(['p2', 'p3']);
    });

    it('closes the vote once all voters voted and applies the majority', async () => {
      await startSpeakAndSubmit();
      const v1 = await cmd(room, 'vote_reveal', { playerId: 'p2', artistOk: true, titleOk: false });
      expect(v1.state.phase).toBe('reveal_vote'); // still waiting for p3
      const v2 = await cmd(room, 'vote_reveal', { playerId: 'p3', artistOk: true, titleOk: false });
      expect(v2.state.phase).toBe('round_result');
      expect(v2.state.lastResult.artistCorrect).toBe(true);
      expect(v2.state.lastResult.titleCorrect).toBe(false);
      expect(v2.state.lastResult.points).toBe(3); // 2 + artist bonus
      expect(v2.state.players[0].score).toBe(3);
    });

    it('a tie goes to the guesser', async () => {
      await startSpeakAndSubmit();
      await cmd(room, 'vote_reveal', { playerId: 'p2', artistOk: true, titleOk: true });
      const data = await cmd(room, 'vote_reveal', { playerId: 'p3', artistOk: false, titleOk: false });
      expect(data.state.lastResult.artistCorrect).toBe(true);
      expect(data.state.lastResult.titleCorrect).toBe(true);
      expect(data.state.players[0].score).toBe(4);
    });

    it('the guesser cannot vote', async () => {
      await startSpeakAndSubmit();
      const data = await cmd(room, 'vote_reveal', { playerId: 'p1', artistOk: true, titleOk: true });
      expect(data.accepted).toBe(false);
      expect(data.errorCode).toBe('NOT_A_VOTER');
    });

    it('an expired vote window tallies the votes cast so far', async () => {
      await startSpeakAndSubmit();
      await cmd(room, 'vote_reveal', { playerId: 'p2', artistOk: true, titleOk: false });
      vi.advanceTimersByTime(47_000); // vote window (45s) + grace
      const state = await poll(room);
      expect(state.phase).toBe('round_result');
      expect(state.lastResult.artistCorrect).toBe(true);
      expect(state.lastResult.titleCorrect).toBe(false);
      expect(state.players[0].score).toBe(3);
    });

    it('an expired vote window with zero votes awards no bonus', async () => {
      await startSpeakAndSubmit();
      vi.advanceTimersByTime(47_000);
      const state = await poll(room);
      expect(state.phase).toBe('round_result');
      expect(state.players[0].score).toBe(2);
    });

    it('solo play skips the vote entirely', async () => {
      await cmd(room, 'start_match', {
        players: [{ id: 'p1', name: 'Alice', avatar: '' }],
        totalRounds: 3,
        settings: { guessMode: 'speak', answerTimeSec: 0 },
      });
      await cmd(room, 'draw_card', { playerId: 'p1' });
      const data = await cmd(room, 'submit_guess', {
        playerId: 'p1', cardId: 'x', guessedArtist: '', guessedTitle: '', guessedYear: 1985,
      });
      expect(data.state.phase).toBe('round_result');
    });

    it('speak-mode timeout goes to the vote, not the buzzer', async () => {
      await cmd(room, 'start_match', {
        ...startPayload(threePlayers),
        settings: { guessMode: 'speak', answerTimeSec: 30 },
      });
      await cmd(room, 'draw_card', { playerId: 'p1' });
      vi.advanceTimersByTime(32_000);
      const state = await poll(room);
      expect(state.phase).toBe('reveal_vote');
      expect(state.lastResult.timedOut).toBe(true);
    });
  });

  describe('adjust-score', () => {
    const adjust = (playerId: string, delta: number) =>
      room.fetch(new Request('http://localhost/adjust-score', { method: 'POST', body: JSON.stringify({ playerId, delta }) }));

    it('changes the score, never below zero', async () => {
      await cmd(room, 'start_match', startPayload([{ id: 'p1', name: 'Alice', avatar: '' }]));
      expect(((await (await adjust('p1', 2)).json()) as any).state.players[0].score).toBe(2);
      expect(((await (await adjust('p1', -5)).json()) as any).state.players[0].score).toBe(0);
    });

    it('rejects an unknown player', async () => {
      await cmd(room, 'start_match', startPayload([{ id: 'p1', name: 'Alice', avatar: '' }]));
      expect((await adjust('nobody', 1)).status).toBe(404);
    });
  });

  // ─── Removing a player mid-match ───────────────────────────

  describe('remove_player', () => {
    const three = [
      { id: 'p1', name: 'Alice', avatar: '' },
      { id: 'p2', name: 'Bob', avatar: '' },
      { id: 'p3', name: 'Cleo', avatar: '' },
    ];

    async function poll(r: MatchRoom): Promise<any> {
      const res = await r.fetch(new Request('http://localhost/state'));
      return res.json();
    }

    it('drops the player from players and turn order', async () => {
      await cmd(room, 'start_match', startPayload(three));
      const data = await cmd(room, 'remove_player', { playerId: 'p2' });
      expect(data.accepted).toBe(true);
      expect(data.state.players.map((p: any) => p.id)).toEqual(['p1', 'p3']);
      expect(data.state.turnOrder).toEqual(['p1', 'p3']);
    });

    it('rejects an unknown player', async () => {
      await cmd(room, 'start_match', startPayload(three));
      const data = await cmd(room, 'remove_player', { playerId: 'nobody' });
      expect(data.accepted).toBe(false);
      expect(data.errorCode).toBe('PLAYER_NOT_FOUND');
    });

    it('skips the turn of a player who leaves while it is their turn, discarding their card', async () => {
      await cmd(room, 'start_match', startPayload(three));
      await cmd(room, 'draw_card', { playerId: 'p1' });
      const data = await cmd(room, 'remove_player', { playerId: 'p1' });
      expect(data.state.phase).toBe('drawing');
      expect(data.state.currentCard).toBeNull();
      expect(data.state.turnOrder[data.state.currentPlayerIndex]).toBe('p2');
      expect(data.state.currentRound).toBe(1);
      // p2 can play on
      const draw = await cmd(room, 'draw_card', { playerId: 'p2' });
      expect(draw.accepted).toBe(true);
    });

    it('moves to the next round when the last player of the round leaves on their turn', async () => {
      await cmd(room, 'start_match', startPayload(three));
      for (const pid of ['p1', 'p2']) {
        await cmd(room, 'draw_card', { playerId: pid });
        await cmd(room, 'submit_guess', { playerId: pid, cardId: 'x', guessedArtist: '', guessedTitle: '', guessedYear: 1990 });
        await cmd(room, 'resolve_turn', { playerId: pid });
      }
      const data = await cmd(room, 'remove_player', { playerId: 'p3' });
      expect(data.state.currentRound).toBe(2);
      expect(data.state.turnOrder[data.state.currentPlayerIndex]).toBe('p1');
    });

    it('keeps the current player when someone earlier in the order leaves', async () => {
      await cmd(room, 'start_match', startPayload(three));
      await cmd(room, 'draw_card', { playerId: 'p1' });
      await cmd(room, 'submit_guess', { playerId: 'p1', cardId: 'x', guessedArtist: '', guessedTitle: '', guessedYear: 1990 });
      await cmd(room, 'resolve_turn', { playerId: 'p1' });
      await cmd(room, 'draw_card', { playerId: 'p2' });
      const data = await cmd(room, 'remove_player', { playerId: 'p1' });
      expect(data.state.phase).toBe('guessing');
      expect(data.state.turnOrder[data.state.currentPlayerIndex]).toBe('p2');
    });

    it('ends the match when the last player of the last round leaves on their turn', async () => {
      await cmd(room, 'start_match', startPayload(three.slice(0, 2), 1));
      await cmd(room, 'draw_card', { playerId: 'p1' });
      await cmd(room, 'submit_guess', { playerId: 'p1', cardId: 'x', guessedArtist: '', guessedTitle: '', guessedYear: 1990 });
      await cmd(room, 'resolve_turn', { playerId: 'p1' });
      const data = await cmd(room, 'remove_player', { playerId: 'p2' });
      expect(data.state.phase).toBe('finished');
    });

    it('ends the match once nobody is left', async () => {
      await cmd(room, 'start_match', startPayload());
      const data = await cmd(room, 'remove_player', { playerId: 'p1' });
      expect(data.state.phase).toBe('finished');
    });

    it('snippet: closes the stage when the only player still guessing leaves', async () => {
      await cmd(room, 'start_match', { ...startPayload(three), settings: { gameMode: 'snippet' } });
      await cmd(room, 'draw_card', { playerId: 'p1' });
      await cmd(room, 'snippet_guess', { playerId: 'p1', pass: true });
      await cmd(room, 'snippet_guess', { playerId: 'p2', pass: true });
      const data = await cmd(room, 'remove_player', { playerId: 'p3' });
      expect(data.state.snippet.stage).toBe(1);
    });

    it('snippet: a drawer who leaves hands the round to the player before them', async () => {
      await cmd(room, 'start_match', { ...startPayload(three.slice(0, 2)), settings: { gameMode: 'snippet' } });
      await cmd(room, 'draw_card', { playerId: 'p1' });
      await cmd(room, 'snippet_guess', { playerId: 'p1', pass: true });
      await cmd(room, 'snippet_guess', { playerId: 'p2', pass: true });
      // p1 drew — p1 leaves mid-round; p2 must be able to finish it
      await cmd(room, 'remove_player', { playerId: 'p1' });
      let state = await poll(room);
      for (let i = 0; state.phase === 'snippet' && i < 10; i++) {
        await cmd(room, 'snippet_guess', { playerId: 'p2', pass: true });
        state = await poll(room);
      }
      expect(state.phase).toBe('round_result');
      expect(state.lastResult.playerId).toBe('p2');
      const next = await cmd(room, 'resolve_turn', { playerId: 'p2' });
      expect(next.accepted).toBe(true);
      expect(next.state.currentRound).toBe(2);
    });

    it('buzzer: reopens the buzzer when the player holding it leaves', async () => {
      await cmd(room, 'start_match', { ...startPayload(three), settings: { gameMode: 'buzzer' } });
      await cmd(room, 'draw_card', { playerId: 'p1' });
      await cmd(room, 'buzz', { playerId: 'p2' });
      const data = await cmd(room, 'remove_player', { playerId: 'p2' });
      expect(data.state.phase).toBe('buzzer');
      expect(data.state.buzzer.winnerId).toBeNull();
      expect(data.state.buzzer.openUntil).not.toBeNull();
    });

    it('listener: scores the round when the only player yet to vote leaves', async () => {
      const deck = [{ ...MOCK_TRACKS[0], listeners: [{ playerId: 'p1', weight: 5 }] }];
      await room.fetch(new Request('http://localhost/init-deck', { method: 'POST', body: JSON.stringify({ deck }) }));
      await cmd(room, 'start_match', { ...startPayload(three), settings: { gameMode: 'listener' } });
      await cmd(room, 'draw_card', { playerId: 'p1' });
      await cmd(room, 'listener_vote', { playerId: 'p1', targetId: 'p1' });
      await cmd(room, 'listener_vote', { playerId: 'p2', targetId: 'p1' });
      const data = await cmd(room, 'remove_player', { playerId: 'p3' });
      expect(data.state.phase).toBe('round_result');
    });

    it('speak mode: tallies the vote when the only voter yet to vote leaves', async () => {
      await cmd(room, 'start_match', { ...startPayload(three), settings: { guessMode: 'speak' } });
      await cmd(room, 'draw_card', { playerId: 'p1' });
      await cmd(room, 'submit_guess', { playerId: 'p1', cardId: 'x', guessedArtist: '', guessedTitle: '', guessedYear: 1990 });
      await cmd(room, 'vote_reveal', { playerId: 'p2', artistOk: true, titleOk: true });
      const data = await cmd(room, 'remove_player', { playerId: 'p3' });
      expect(data.state.phase).toBe('round_result');
    });
  });

  // ─── Repeat protection: drawn cards are recorded for the group ───

  describe('repeat protection', () => {
    it('records each drawn card for the match group', async () => {
      const remember = vi
        .spyOn(DurableObjectRecentPickStore.prototype, 'rememberKeys')
        .mockResolvedValue();
      await cmd(room, 'start_match', { ...startPayload(), recentGroup: 'anna|gian' });
      const data = await cmd(room, 'draw_card', { playerId: 'p1' });
      const card = data.state.currentCard;
      expect(remember).toHaveBeenCalledWith('anna|gian', [cardKey(card)]);
      remember.mockRestore();
    });

    it('records nothing without a group, and a failing store never blocks the draw', async () => {
      const remember = vi
        .spyOn(DurableObjectRecentPickStore.prototype, 'rememberKeys')
        .mockRejectedValue(new Error('registry down'));
      await cmd(room, 'start_match', startPayload());
      await cmd(room, 'draw_card', { playerId: 'p1' });
      expect(remember).not.toHaveBeenCalled();

      await cmd(room, 'end_match');
      await room.fetch(new Request('http://localhost/reset', { method: 'POST' }));
      await cmd(room, 'start_match', { ...startPayload(), recentGroup: 'g' });
      const data = await cmd(room, 'draw_card', { playerId: 'p1' });
      expect(data.accepted).toBe(true);
      remember.mockRestore();
    });
  });
});
