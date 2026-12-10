// Server-side zod schema for write paths (#616). Kept out of money.ts, which
// client components import, so zod stays out of their bundle.

import { z } from "zod";
import { isTwoDecimalCurrency } from "./money";

export const UNSUPPORTED_CURRENCY_MESSAGE = "Unsupported currency: only 2-decimal ISO-4217 currencies are supported";

export const twoDecimalCurrencySchema = z
  .string()
  .refine(isTwoDecimalCurrency, { message: UNSUPPORTED_CURRENCY_MESSAGE })
  .transform((code) => code.toUpperCase());
