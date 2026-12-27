/**
 * The seam to a device NerdPoll installs the agent on (#207). It is apart from
 * SshRunner on purpose: discovery only reads, and nothing in it can reach this.
 * The commands come from a platform module such as iosxe.ts.
 */
import type ssh2 from "ssh2";
import { connect, type SshCredential } from "../discovery/ssh.js";

export type DeviceTarget = { host: string; port: number; credential: SshCredential; knownHostKey: string };

export interface DeviceSession {
  readonly hostKey: string;
  /** Type one command, and give what the device printed before its next prompt. */
  run(command: string, timeoutMs: number): Promise<string>;
  close(): void;
}

export interface DeviceAccess {
  open(target: DeviceTarget, signal: AbortSignal): Promise<DeviceSession>;
  /** Copy a file to the device with SCP. */
  copy(target: DeviceTarget, file: { path: string; size: number; data: AsyncIterable<Buffer> }, onProgress: (sent: number) => void, signal: AbortSignal): Promise<void>;
}

const CONNECT_MS = 20_000;
/** A copy may take many minutes, but never this long without progress. */
const STALL_MS = 120_000;
const MAX_ANSWER = 4 * 1024 * 1024;

/** The device asked something no command here expects. */
export class DeviceAskedError extends Error {}

/** A character and the backspace that takes it back. */
const ERASED = new RegExp(`.${String.fromCharCode(8)}`, "g");
const PROMPT = /(?:^|\n)([\w.-]{1,64})(\([\w\-/. ]+\))?([>#]) ?$/;
const QUESTION = /(?:\[confirm\]|\[yes\/no\]:?|\]\?) ?$/i;

function aborted(): Error {
  return new Error("It was stopped.");
}

/** An interactive session on a command line with prompts such as `Switch#` and `Switch(config)#`. */
export function openShell(client: ssh2.Client, hostKey: string, signal: AbortSignal): Promise<DeviceSession> {
  // Short commands, each waited for: do not hold them back to fill a packet.
  client.setNoDelay(true);
  return new Promise((resolve, reject) => {
    // Wide, so that the device does not redraw a long line while it is typed.
    client.shell({ term: "vt100", cols: 511, rows: 1000 }, (error, stream) => {
      if (error) {
        reject(error);
        return;
      }
      let buffer = "";
      let ended = false;
      let waiting: { check: () => void; fail: (error: Error) => void } | null = null;
      const end = (why: Error) => {
        ended = true;
        waiting?.fail(why);
      };
      stream.on("data", (chunk: Buffer) => {
        buffer = (buffer + chunk.toString("utf8")).slice(-MAX_ANSWER);
        waiting?.check();
      });
      stream.on("close", () => end(new Error("The device closed the session.")));
      client.on("error", () => end(new Error("The connection to the device was lost.")));
      signal.addEventListener("abort", () => end(aborted()), { once: true });

      const answer = (timeoutMs: number, name: string | null) =>
        new Promise<{ text: string; name: string }>((done, fail) => {
          if (ended) {
            fail(signal.aborted ? aborted() : new Error("The device closed the session."));
            return;
          }
          const finish = (act: () => void) => {
            clearTimeout(timer);
            waiting = null;
            act();
          };
          const timer = setTimeout(() => finish(() => fail(new Error(`The device did not answer within ${Math.round(timeoutMs / 1000)} seconds.`))), timeoutMs);
          const check = () => {
            const text = buffer.replace(/\r/g, "").replace(ERASED, "");
            const prompt = PROMPT.exec(text);
            // In configuration mode a long host name is cut short, so its start is what counts.
            if (prompt && (name === null || prompt[1]!.slice(0, 15) === name.slice(0, 15))) {
              buffer = "";
              finish(() => done({ text: text.slice(0, prompt.index), name: prompt[1]! }));
            } else if (QUESTION.test(text)) finish(() => fail(new DeviceAskedError(`The device asked: ${text.trim().split("\n").pop()!.slice(0, 160)}`)));
          };
          waiting = { check, fail: (why) => finish(() => fail(why)) };
          check();
        });

      void (async () => {
        const { name } = await answer(CONNECT_MS, null);
        const run = async (command: string, timeoutMs: number) => {
          if (/[\r\n]/.test(command)) throw new Error("A command is one line.");
          buffer = "";
          stream.write(`${command}\n`);
          const { text } = await answer(timeoutMs, name);
          // The first line is the command, as the device echoes it.
          const from = text.indexOf("\n");
          return from < 0 ? "" : text.slice(from + 1);
        };
        await run("terminal length 0", CONNECT_MS);
        await run("terminal width 0", CONNECT_MS);
        resolve({
          hostKey,
          run,
          close: () => {
            ended = true;
            client.end();
          },
        });
      })().catch(reject);
    });
  });
}

/** The sending side of SCP: one file, to a path on the device. */
export function sendFile(client: ssh2.Client, file: { path: string; size: number; data: AsyncIterable<Buffer> }, onProgress: (sent: number) => void, signal: AbortSignal, stallMs = STALL_MS): Promise<void> {
  return new Promise((resolve, reject) => {
    // It goes into a command line.
    if (!/^[\w./:-]+$/.test(file.path)) {
      reject(new Error("The path is not one NerdPoll writes."));
      return;
    }
    client.exec(`scp -t ${file.path}`, (error, stream) => {
      if (error) {
        reject(error);
        return;
      }
      let settled = false;
      let heard = Buffer.alloc(0);
      let wake: (() => void) | null = null;
      let timer = setTimeout(() => undefined, 0);
      const finish = (why?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        stream.destroy();
        wake?.();
        if (why) reject(why);
        else resolve();
      };
      const alive = () => {
        clearTimeout(timer);
        timer = setTimeout(() => finish(new Error(`The copy made no progress for ${Math.round(stallMs / 1000)} seconds.`)), stallMs);
      };
      const nudge = () => {
        alive();
        wake?.();
      };
      alive();
      stream.on("data", (chunk: Buffer) => {
        heard = Buffer.concat([heard, chunk]);
        nudge();
      });
      stream.stderr.on("data", (chunk: Buffer) => {
        heard = Buffer.concat([heard, Buffer.from([1]), chunk]);
        nudge();
      });
      stream.on("drain", nudge);
      // Its last answer and the end arrive together: hear the answer first.
      stream.on("close", () => setImmediate(() => finish(new Error("The device ended the copy. Check its free space and that the credential may use SCP."))));
      client.on("error", () => finish(new Error("The connection to the device was lost during the copy.")));
      signal.addEventListener("abort", () => finish(aborted()), { once: true });
      const pause = () => new Promise<void>((done) => (wake = done));
      const failIfSettled = () => {
        if (settled) throw aborted();
      };
      /** A zero byte is yes. One or two, and a line, is a refusal. */
      const accepted = async () => {
        while (heard.length === 0 || (heard[0] !== 0 && !heard.includes(10))) {
          failIfSettled();
          await pause();
        }
        if (heard[0] !== 0) throw new Error(`The device refused the file: ${heard.toString("utf8").replace(/[^\x20-\x7e]+/g, " ").trim().slice(0, 160)}`);
        heard = heard.subarray(1);
      };
      void (async () => {
        await accepted();
        stream.write(`C0644 ${file.size} ${file.path.split(/[/:]/).pop()}\n`);
        await accepted();
        let sent = 0;
        for await (const piece of file.data) {
          failIfSettled();
          if (heard.length) await accepted();
          sent += piece.length;
          if (!stream.write(piece)) await pause();
          failIfSettled();
          alive();
          onProgress(sent);
        }
        stream.write(Buffer.from([0]));
        await accepted();
        finish();
      })().catch((why: Error) => finish(why));
    });
  });
}

export const ssh2Access: DeviceAccess = {
  async open(target, signal) {
    const { client, hostKey } = await connect(target.host, target.port, target.credential, target.knownHostKey, CONNECT_MS);
    client.on("error", () => undefined);
    try {
      return await openShell(client, hostKey, signal);
    } catch (error) {
      client.end();
      throw error;
    }
  },
  async copy(target, file, onProgress, signal) {
    const { client } = await connect(target.host, target.port, target.credential, target.knownHostKey, CONNECT_MS);
    client.on("error", () => undefined);
    try {
      await sendFile(client, file, onProgress, signal);
    } finally {
      client.end();
    }
  },
};
