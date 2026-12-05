// src/features/admin/adminAnswers.ts
//
// The answers every `admin` handler shares when the request never reaches a feature.

import { ActionResult, failure } from '../../core/actionResult';

export type Params = Record<string, unknown>;

/** The feature that would carry out the action is not enabled on this agent. */
export const unavailable = (feature: string): ActionResult => failure('unavailable', feature);

/** `field` of the request does not have the shape the action needs. */
export const malformed = (field: string): ActionResult => failure('invalid', field);

/** The first of `required` that is not a string, or of `optional` that is present and not one. */
export function malformedField(params: Params, required: string[], optional: string[] = []): string | null {
  for (const key of required) if (typeof params[key] !== 'string') return key;
  for (const key of optional) if (params[key] !== undefined && typeof params[key] !== 'string') return key;
  return null;
}

/** The first optional key that is present but not a boolean. */
export function malformedFlag(params: Params, optional: string[]): string | null {
  for (const key of optional) if (params[key] !== undefined && typeof params[key] !== 'boolean') return key;
  return null;
}

/** The first required key that is not a whole number. */
export function malformedNumber(params: Params, required: string[]): string | null {
  for (const key of required) if (!Number.isInteger(params[key])) return key;
  return null;
}
