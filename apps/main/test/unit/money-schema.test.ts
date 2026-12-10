// #616 — the zod schema write routes compose with .optional() / .default("USD").
import { describe, it, expect } from "vitest";
import { z } from "zod";
import { twoDecimalCurrencySchema } from "@/lib/money-schema";

describe("twoDecimalCurrencySchema (#616)", () => {
  it("normalises an accepted code to uppercase so the stored value is canonical", () => {
    expect(twoDecimalCurrencySchema.parse("cad")).toBe("CAD");
    expect(twoDecimalCurrencySchema.parse("Cop")).toBe("COP");
  });

  it.each(["JPY", "KWD", "ZZZ", "XAU", " USD", ""])("rejects %j", (c) => {
    expect(twoDecimalCurrencySchema.safeParse(c).success).toBe(false);
  });

  it("composes with .optional(): omitted stays undefined, a bad value still fails", () => {
    const s = z.object({ currency: twoDecimalCurrencySchema.optional() });
    expect(s.parse({})).toEqual({});
    expect(s.parse({ currency: "eur" })).toEqual({ currency: "EUR" });
    expect(s.safeParse({ currency: "JPY" }).success).toBe(false);
  });

  it('composes with .default("USD")', () => {
    const s = z.object({ currency: twoDecimalCurrencySchema.default("USD") });
    expect(s.parse({})).toEqual({ currency: "USD" });
    expect(s.safeParse({ currency: "KRW" }).success).toBe(false);
  });
});
