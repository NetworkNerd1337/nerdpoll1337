import { ControllerError, jsonOf, paced, statusProblem, type ControllerResponse, type ControllerSignIn } from "./http.js";
import { asObject, textOf } from "./model.js";

/**
 * Where NerdPoll signs in for a token (#307, #308): the only addresses it ever sends a POST to. Aruba Central's is HPE's
 * own sign-in service, the same for every region. Catalyst Center's and vCenter's are paths of the controller itself.
 */
export const SIGN_INS = {
  aruba_central: "https://sso.common.cloud.hpe.com/as/token.oauth2",
  catalyst_center: "/dna/system/api/v1/auth/token",
  vcenter: "/sdk/vim25/8.0.1.0/SessionManager/SessionManager/Login",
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

/** How each product takes the name and the secret, and where it gives the token. */
const FORMS: Record<
  keyof typeof SIGN_INS,
  { type: string; body: (name: string, secret: string) => string; basic: boolean; token: (answer: ControllerResponse, host: string) => unknown; header: (token: string) => Record<string, string> }
> = {
  aruba_central: {
    type: "application/x-www-form-urlencoded",
    body: () => "grant_type=client_credentials",
    basic: true,
    token: (answer, host) => asObject(jsonOf(host, answer)).access_token,
    header: (token) => ({ authorization: `Bearer ${token}` }),
  },
  catalyst_center: { type: "application/json", body: () => "", basic: true, token: (answer, host) => asObject(jsonOf(host, answer)).Token, header: (token) => ({ "x-auth-token": token }) },
  vcenter: {
    type: "application/json",
    body: (userName, password) => JSON.stringify({ userName, password }),
    basic: false,
    token: (answer) => answer.headers[VCENTER_SESSION],
    header: (token) => ({ [VCENTER_SESSION]: token }),
  },
};

const VCENTER_SESSION = "vmware-api-session-id";

/** vCenter answers a refusal with 500 and names the fault in the answer. A property that is not set has no content. */
export function vcenterStatus(answer: ControllerResponse): number {
  if (answer.status === 200 && answer.body.trim() === "") return 204;
  if (answer.status !== 500) return answer.status;
  const fault = /"_typeName"\s*:\s*"(\w+)"/.exec(answer.body)?.[1] ?? "";
  return { InvalidLogin: 401, NotAuthenticated: 401, NoPermission: 403, ManagedObjectNotFound: 404 }[fault] ?? 500;
}

/** Signs in, and gives the header the token goes in. The reader calls it once, and again when the token has run out. */
export function tokenHeaders(options: SignInOptions): () => Promise<Record<string, string>> {
  const url = new URL(SIGN_INS[options.product], options.base);
  const form = FORMS[options.product];
  const request = {
    url,
    headers: {
      ...(form.basic ? { authorization: `Basic ${Buffer.from(`${options.name}:${options.secret}`).toString("base64")}` } : {}),
      "content-type": form.type,
    },
    caCertificate: options.caCertificate,
    tlsServerName: options.tlsServerName,
    body: form.body(options.name, options.secret),
  };
  return async () => {
    const answer = await paced(url.host, options, () => options.transport(request));
    // OAuth says invalid_client with 400 or 401.
    const said = options.product === "vcenter" ? vcenterStatus(answer) : answer.status;
    const status = options.product === "aruba_central" && said === 400 ? 401 : said;
    if (options.product === "vcenter" && status === 404) throw new ControllerError(`${url.host} does not have the API that NerdPoll reads. It needs vCenter 8.0 Update 1 or later.`, 404);
    if (status !== 200 && status !== 204) throw new ControllerError(statusProblem(url.host, status, options.who), status);
    const token = textOf(form.token(answer, url.host), 8192);
    if (!/^[\x21-\x7e]+$/.test(token)) throw new ControllerError(`${url.host} signed ${options.who} in and gave no token.`);
    return form.header(token);
  };
}
