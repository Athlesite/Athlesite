/**
 * The only door to the fictional example athletes.
 *
 * The dynamic import sits behind a check on `process.env.NODE_ENV`. A production build replaces
 * that with the constant "production", the branch is dead, and the bundler leaves the example
 * data out of the output entirely (checked in docs/proposals/studio-u1-looks.md). Nothing else
 * in the app may import the mock-athletes module.
 */

export type Examples = Record<string, { data: Record<string, unknown>; design: Record<string, unknown> }>;

export async function loadExamples(): Promise<Examples> {
  if (process.env.NODE_ENV !== "production") {
    return (await import("@/lib/studio-render/ported/mock-athletes")).EXAMPLES;
  }
  return {};
}
