// Ports for the lab the suite starts. Not the lab's defaults (8795, 8796), so a
// lab you run by hand does not clash with the suite.
export const LAB_PORT = 8797;
export const LAB_NERDGRAM_PORT = 8798;
export const BASE_URL = `http://127.0.0.1:${LAB_PORT}`;
// The NerdPoll the key rotation rows (95-rotate-key) start, stop, and rotate:
// its own server and data folder, so the lab's key never changes.
export const ROTATE_PORT = 8799;
