// Ports for the lab the suite starts. Not the lab's defaults (8795, 8796), so a
// lab you run by hand does not clash with the suite.
export const LAB_PORT = 8797;
export const LAB_NERDGRAM_PORT = 8798;
export const BASE_URL = `http://127.0.0.1:${LAB_PORT}`;
// A NerdPoll of a test file's own (ownServer.ts), for the rows that stop,
// rotate, back up, or restore it, so the lab never changes underneath them.
export const OWN_PORT = 8799;
