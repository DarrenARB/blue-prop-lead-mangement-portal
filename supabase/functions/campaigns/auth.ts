// Small helpers for reading the caller's sign-in token and building lemlist's Basic auth header.
export const bearerOf = (req: Request) => (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
export const basicAuth = (k: string) => "Basic " + btoa(":" + k);
