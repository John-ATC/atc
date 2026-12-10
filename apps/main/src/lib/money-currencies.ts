// ISO-4217 alphabetic codes whose minor-unit exponent is 2 (#616). Written from
// memory, NOT checked against the published ISO-4217 list (tracked in the PR).
// Zero-decimal (JPY, KRW, VND, CLP, ISK, ...), three-decimal (KWD, BHD, OMR,
// JOD, TND, IQD, LYD), four-decimal, funds, metals and test/no-currency codes
// (XAU, XTS, XXX, ...) are deliberately absent. Pure data: safe in client bundles.
export const TWO_DECIMAL_CURRENCIES: ReadonlySet<string> = new Set([
  "AED", "AFN", "ALL", "AMD", "ANG", "AOA", "ARS", "AUD", "AWG", "AZN",
  "BAM", "BBD", "BDT", "BMD", "BND", "BOB", "BRL", "BSD", "BTN", "BWP", "BYN", "BZD",
  "CAD", "CDF", "CHF", "CNY", "COP", "CRC", "CUP", "CVE", "CZK",
  "DKK", "DOP", "DZD",
  "EGP", "ERN", "ETB", "EUR",
  "FJD", "FKP",
  "GBP", "GEL", "GHS", "GIP", "GMD", "GTQ", "GYD",
  "HKD", "HNL", "HTG", "HUF",
  "IDR", "ILS", "INR", "IRR",
  "JMD",
  "KES", "KGS", "KHR", "KPW", "KYD", "KZT",
  "LAK", "LBP", "LKR", "LRD", "LSL",
  "MAD", "MDL", "MGA", "MKD", "MMK", "MNT", "MOP", "MRU", "MUR", "MVR", "MWK", "MXN", "MYR", "MZN",
  "NAD", "NGN", "NIO", "NOK", "NPR", "NZD",
  "PAB", "PEN", "PGK", "PHP", "PKR", "PLN",
  "QAR",
  "RON", "RSD", "RUB",
  "SAR", "SBD", "SCR", "SDG", "SEK", "SGD", "SHP", "SLE", "SOS", "SRD", "SSP", "STN", "SVC", "SYP", "SZL",
  "THB", "TJS", "TMT", "TOP", "TRY", "TTD", "TWD", "TZS",
  "UAH", "USD", "UYU", "UZS",
  "VED", "VES",
  "WST",
  "XCD", "XCG",
  "YER",
  "ZAR", "ZMW", "ZWG",
]);
