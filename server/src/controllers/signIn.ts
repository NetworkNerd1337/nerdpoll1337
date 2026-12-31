import { ControllerError, jsonOf, paced, statusProblem, type ControllerSignIn } from "./http.js";
import { asObject, textOf } from "./model.js";

/**
 * Where NerdPoll signs in for a token (#307): the only two addresses it ever sends a POST to. Aruba Central's is HPE's
 * own sign-in service, the same for every region. Catalyst Center's is a path of the controller itself.
 */
export const SIGN_INS = {
  aruba_central: "https://sso.common.cloud.hpe.com/as/token.oauth2",
  catalyst_center: "/dna/system/api/v1/auth/token",
} as const;

export type SignInOptions = {
  product: keyof typeof SIGN_INS;
  base: string;
  /** The client ID, or the user name. */
  name: string;
  secret: string;
  /** What the errors call whoever signs in. */
  who: string;
  caCertificate: string;
  tlsServerName: string;
  transport: ControllerSignIn;
  sleep?: (ms: number) => Promise<void>;
  stopped?: () => boolean;
};

/** Signs in, and gives the header the token goes in. The reader calls it once, and again when the token has run out. */
export function tokenHeaders(options: SignInOptions): () => Promise<Record<string, string>> {
  const url = new URL(SIGN_INS[options.product], options.base);
  const request = {
    url,
    headers: {
      authorization: `Basic ${Buffer.from(`${options.name}:${options.secret}`).toString("base64")}`,
      "content-type": options.product === "aruba_central" ? "application/x-www-form-urlencoded" : "application/json",
    },
    caCertificate: options.caCertificate,
    tlsServerName: options.tlsServerName,
    body: options.product === "aruba_central" ? "grant_type=client_credentials" : "",
  };
  return async () => {
    const answer = await paced(url.host, options, () => options.transport(request));
    // OAuth says invalid_client with 400 or 401.
    const refused = options.product === "aruba_central" && answer.status === 400;
    if (answer.status !== 200) throw new ControllerError(statusProblem(url.host, refused ? 401 : answer.status, options.who), refused ? 401 : answer.status);
    const body = asObject(jsonOf(url.host, answer));
    const token = textOf(options.product === "aruba_central" ? body.access_token : body.Token, 8192);
    if (!/^[\x21-\x7e]+$/.test(token)) throw new ControllerError(`${url.host} signed ${options.who} in and gave no token.`);
    const headers: Record<string, string> = options.product === "aruba_central" ? { authorization: `Bearer ${token}` } : { "x-auth-token": token };
    return headers;
  };
}
