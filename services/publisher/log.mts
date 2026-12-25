/** One line of JSON for each thing worth knowing afterwards. Never a token, key, account id, path or word of the athlete's. */

export type LogEvent = { event: string; [field: string]: string | number | boolean | null | Record<string, number> };
export type Log = (event: LogEvent) => void;

export const consoleLog: Log = (event) => console.log(JSON.stringify({ at: new Date().toISOString(), ...event }));
export const noLog: Log = () => undefined;
