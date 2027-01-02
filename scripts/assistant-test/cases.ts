import type { TestCase } from "./case";
import { KEPT_ASKING } from "./kept-asking";
import { KEPT_SETTINGS } from "./kept-settings";
import { KEPT_ORDERS } from "./orders";
import { PRACTICE } from "./practice";

export const CASES = {
  practice: PRACTICE,
  kept: [...KEPT_SETTINGS, ...KEPT_ASKING, ...KEPT_ORDERS],
} satisfies Record<string, TestCase[]>;
/** Goes up when the cases kept aside are replaced by new ones, and only then. */
export const KEPT_ROUND = 1;

export type CaseSet = keyof typeof CASES;
