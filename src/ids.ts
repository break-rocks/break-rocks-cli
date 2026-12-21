// Identifiers made by the CLI: the UUIDv7 that the platform asks for a requestId and for the id of a message, time-ordered
// (RFC 9562). The server refuses one dated more than a minute away from its own clock (CLOCK_SKEW, MESSAGE_ID_INVALID), so
// an id made now is dated on the server's clock once an answer has shown the machine's clock 30 s or more away from it
// (the Date header of every answer of the API: observeServerDate). The offset lives in the memory of the process only.
import { randomBytes } from 'node:crypto';

/** Below this, the machine's clock is kept (the offset is zero); at or above it, the server's clock dates the ids. */
export const SKEW_THRESHOLD_MS = 30_000;
/** An offset within this of the one known is the same (the Date header counts whole seconds, plus the trip). */
const SAME_OFFSET_MS = 2_000;
/** How many ids made now are remembered, to be told from the ones given (redateIds). */
const REMEMBERED = 1_000;
/** The counter of a millisecond (rand_a, 12 bits); a new millisecond starts it in its lower half. */
const COUNTER_MAX = 0xFFF;

type Clock = { now(): number };

/** The single generator of the process: the offset of the server's clock, the last id's millisecond and counter. */
const state = { offset: 0, epoch: 0, lastMs: Number.NEGATIVE_INFINITY, counter: 0, made: new Set<string>() };

function format(ms: number, counter: number | undefined): string {
  const b = randomBytes(16);
  const big = BigInt(Math.trunc(ms));
  for (let i = 0; i < 6; i++) b[i] = Number((big >> BigInt(8 * (5 - i))) & 0xFFn);
  if (counter === undefined) b[6] = (b[6] & 0x0F) | 0x70;
  else { b[6] = 0x70 | ((counter >> 8) & 0x0F); b[7] = counter & 0xFF; }
  b[8] = (b[8] & 0x3F) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** A UUIDv7 at [at] (milliseconds since the epoch), kept as given; without it, an id of now (newId on the machine's clock). */
export function uuidv7(at?: number): string {
  return at === undefined ? newId({ now: () => Date.now() }) : format(at, undefined);
}

/**
 * A UUIDv7 of now: [clock]'s time (the machine's) moved by the offset of the server's clock, after every id made before
 * (a counter within a millisecond, never going back), unless that order would date it 30 s or more ahead of the server's
 * clock (the offset went back): then the sequence starts again from the server's clock.
 */
export function newId(clock: Clock): string {
  const now = Math.trunc(clock.now() + state.offset);
  if (now > state.lastMs || state.lastMs - now >= SKEW_THRESHOLD_MS) {
    state.lastMs = now;
    state.counter = randomBytes(2).readUInt16BE(0) & 0x7FF;
  } else if (state.counter < COUNTER_MAX) {
    state.counter += 1;
  } else {
    state.lastMs += 1;
    state.counter = randomBytes(2).readUInt16BE(0) & 0x7FF;
  }
  const id = format(state.lastMs, state.counter);
  state.made.add(id);
  if (state.made.size > REMEMBERED) state.made.delete(state.made.values().next().value as string);
  return id;
}

/**
 * Learns the server's clock from the Date header of one of its answers, received at [machineNow]: an offset of 30 s or more
 * is kept, a smaller one sets it back to zero. Answers whether the offset known changed.
 */
export function observeServerDate(date: string | null | undefined, machineNow: number): boolean {
  if (!date) return false;
  const server = Date.parse(date);
  if (!Number.isFinite(server)) return false;
  const measured = server - machineNow;
  const next = Math.abs(measured) >= SKEW_THRESHOLD_MS ? measured : 0;
  if (Math.abs(next - state.offset) <= SAME_OFFSET_MS) return false;
  state.offset = next;
  state.epoch += 1;
  return true;
}

/** The offset of the server's clock in use (milliseconds; zero: the machine's clock). */
export const serverClockOffset = (): number => state.offset;
/** A count that moves whenever the offset known changes: compared before and after a refusal (CLOCK_SKEW). */
export const serverClockEpoch = (): number => state.epoch;

/** [value] with every id this generator made now (at any depth) replaced by a new one; the ids given are kept. */
export function redateIds<T>(value: T, clock: Clock): T {
  if (typeof value === 'string') return (state.made.has(value) ? newId(clock) : value) as T;
  if (Array.isArray(value)) return value.map((v) => redateIds(v, clock)) as T;
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redateIds(v, clock)])) as T;
  }
  return value;
}

/** Forgets the offset and the sequence (tests: each starts on a machine whose clock is right). */
export function resetIdClock(): void {
  Object.assign(state, { offset: 0, epoch: 0, lastMs: Number.NEGATIVE_INFINITY, counter: 0, made: new Set<string>() });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A line's requestId: the one given (a UUID in lowercase), else a UUIDv7 of now. */
export function requestIdOf(given: string | undefined, clock: Clock): string {
  if (given === undefined || given === null || given === '') return newId(clock);
  return UUID.test(String(given)) ? String(given).toLowerCase() : String(given);
}
