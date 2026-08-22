/**
 * A tiny logging seam so the live UG interop code can surface anomalies (an unrecognised transport
 * signal, a mute that never got confirmed) without a return channel to report them through — 3.5
 * gives `UgInterop` a proper failure channel; until then, this is the visibility this module has.
 * Injectable so tests can assert on it instead of on real `console` output.
 */
export interface Logger {
  warn(message: string, detail?: unknown): void;
}

export const consoleLogger: Logger = {
  warn(message, detail) {
    if (detail === undefined) {
      console.warn(`[tabspot] ${message}`);
    } else {
      console.warn(`[tabspot] ${message}`, detail);
    }
  },
};
