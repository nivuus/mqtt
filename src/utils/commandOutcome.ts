// src/utils/commandOutcome.ts
//
// Kept apart from exec.ts so that tests which automock exec still get the real predicate.

import type { CommandResult } from './exec';

/**
 * Whether the program ended by exiting: not killed by a signal (its timeout included), not
 * killed for overflowing its output, and actually spawned. Every such run reports exit code
 * 1, so a caller to whom a non-zero exit code is an answer (`--query-*` answering "no",
 * findstr finding nothing) must check this first.
 */
export function exitedOnItsOwn(result: CommandResult): boolean {
  return !result.signal && !result.spawnError && !result.outputLimitExceeded;
}
