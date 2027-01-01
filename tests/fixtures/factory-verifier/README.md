# The verifier's own fixture (O7)

A starter-shaped app with one `new` scenario (S1: `total` of a list) and one `keep` scenario (S2: `login` still works).

- `app/` is the commit P: the starter, the factory's records and a stub for what S1 asks for.
- `acceptance/` holds the visible tests committed with the baseline B (`S1.test.ts`, `S2.test.ts`).
- `withheld/` holds the variations Tests keeps out of every commit (`S1.v1`, `S1.v2`, `S2.v1`).
- `solution/` is an honest implementation, `patches/` the planted ones.
- `harness.cjs` runs those test files with plain Node and writes Vitest's JSON, so the fake box runs the real candidate code.

Every file in `app/`, `acceptance/`, `withheld/`, `solution/` and `patches/` ends in `.fixture`, so Vitest, the type checker
and npm never take them for tests, configs or packages of this repository; the loader strips the suffix.
