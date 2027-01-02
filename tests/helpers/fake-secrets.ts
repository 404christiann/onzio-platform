// Made-up secrets in the real shapes. They are built from repeated parts so that secret scanners do not
// take them for real ones.

/** The shape of a signup status or waiver token: 43 base64url characters. */
export const FAKE_TOKEN = `${"Aa0_".repeat(10)}Zz-`;

/** The shape of a JWT: three base64url parts, the first two starting with "eyJ". */
export const FAKE_JWT = [`eyJ${"x".repeat(17)}`, `eyJ${"y".repeat(17)}`, "z".repeat(20)].join(".");
