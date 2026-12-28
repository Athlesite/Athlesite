/**
 * Waiting in a test for something observable, and saying so when it never comes. A wait that returns
 * quietly after its time is up leaves the failure to show later, somewhere else, as something else.
 */
export type WaitOptions = {
  /** What was waited for, in words. */
  what: string;
  /** Lets time pass, a little: in a rendered test, one `act` around a short sleep. */
  tick: () => Promise<void>;
  /** The longest to wait, by the clock. */
  ms?: number;
  /** What could be seen instead, for the message. */
  observe?: () => string;
};

export async function waitUntil(done: () => boolean, { what, tick, ms = 5000, observe }: WaitOptions): Promise<void> {
  const deadline = performance.now() + ms;
  while (!done()) {
    if (performance.now() >= deadline) {
      throw new Error(`timed out after ${ms} ms waiting for ${what}${observe ? `; observed: ${observe()}` : ""}`);
    }
    await tick();
  }
}
