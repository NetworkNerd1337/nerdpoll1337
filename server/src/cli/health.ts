/**
 * Whether NerdPoll answers in this container: the image's HEALTHCHECK runs it.
 * With HTTPS on (#218), plain HTTP says so, and the same is asked over HTTPS.
 * The certificate is for the name people use, not for loopback, so it is not
 * checked: this asks whether the process works, not who it is.
 */
import { get as getPlain, type IncomingMessage } from "node:http";
import { get as getSecure } from "node:https";

const options = { host: "127.0.0.1", port: Number(process.env.PORT || 8790), path: "/api/health", timeout: 2_500, agent: false } as const;

const status = (secure: boolean) =>
  new Promise<{ code: number; body: string }>((resolve, reject) => {
    const take = (res: IncomingMessage) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ code: res.statusCode ?? 0, body }));
    };
    const request = secure ? getSecure({ ...options, rejectUnauthorized: false, ciphers: "DEFAULT:@SECLEVEL=0" }, take) : getPlain(options, take);
    request.on("timeout", () => request.destroy(new Error("No answer")));
    request.on("error", reject);
  });

try {
  let answer = await status(false);
  if (answer.code === 403 && answer.body.includes("https_required")) answer = await status(true);
  process.exitCode = answer.code === 200 ? 0 : 1;
} catch {
  process.exitCode = 1;
}
