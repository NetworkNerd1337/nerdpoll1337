// Route gate. Runs in CI on every pull request. Node built-ins only.
//
// 1. Every route the server registers is listed in the route table in
//    docs/api.md, and every row of that table is a route the server registers.
// 2. Every row says who may call it: anyone, user, operator, admin, or scan. The server
//    test server/test/routes.test.ts calls every row as an anonymous caller,
//    a viewer, and an operator, and checks that the server enforces it.
// 3. Every route is called by at least one server test, with the path written
//    out (`/api/networks/${id}/scan`), so a new route cannot land untested.
//    A call the test expects to be refused on the same line (`.toBe(403)`)
//    does not count: each route needs a test of what it does, not only of who
//    it turns away.
// 4. Every API call the web app makes (`get("/networks")`, `del(\`/users/${id}\`)`,
//    or a literal `/api/...` link) names a route the server registers, so a
//    renamed or removed route cannot break a page silently.
//
// Routes are read from the source: `api.use("/prefix", ..., fooRoutes(ctx))`
// in server/src/app.ts, and `router.get("/path", ...)` inside each
// `export function fooRoutes`. A route registered any other way fails the gate,
// so it cannot hide from it.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const METHODS = "get|post|put|patch|delete";
export const WHO = new Set(["anyone", "user", "operator", "admin", "scan"]);

function tsFiles(dir, found = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) tsFiles(full, found);
    else if (name.endsWith(".ts")) found.push(full);
  }
  return found;
}

/** Strip line comments and block comments, keeping line breaks. */
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
}

/** `/a` + `/` is `/a`; `/a` + `/b` is `/a/b`. */
function joinPath(prefix, path) {
  if (path === "/") return prefix || "/";
  return `${prefix}${path}`;
}

/** Every route the server registers, as `METHOD /api/path`. */
export function registeredRoutes(serverSrc = join(root, "server", "src")) {
  const problems = [];
  const app = stripComments(readFileSync(join(serverSrc, "app.ts"), "utf8"));
  const mounts = new Map();
  for (const match of app.matchAll(/api\.use\(\s*"([^"]+)"[^;]*?\b(\w+Routes)\(ctx\)\s*\)/g)) mounts.set(match[2], match[1]);
  const routes = new Map();
  const add = (method, path, where) => {
    const key = `${method.toUpperCase()} ${path}`;
    if (routes.has(key)) problems.push(`${key} is registered twice (${routes.get(key)} and ${where}).`);
    routes.set(key, where);
  };
  for (const match of app.matchAll(new RegExp(`\\bapi\\.(${METHODS})\\(\\s*"([^"]+)"`, "g"))) add(match[1], joinPath("/api", match[2]), "server/src/app.ts");
  for (const match of app.matchAll(new RegExp(`\\bapi\\.(${METHODS})\\((?!\\s*")`, "g"))) problems.push(`server/src/app.ts registers a route whose path is not a string literal: ${match[0]}`);

  for (const file of tsFiles(serverSrc)) {
    const text = stripComments(readFileSync(file, "utf8"));
    if (file === join(serverSrc, "app.ts") || !/\bRouter\(\)/.test(text)) continue;
    const where = relative(root, file);
    // Split the file at each exported router factory.
    const starts = [...text.matchAll(/export function (\w+Routes)\s*\(/g)];
    if (starts.length === 0) problems.push(`${where} creates a Router outside an exported *Routes function.`);
    starts.forEach((start, i) => {
      const body = text.slice(start.index, starts[i + 1]?.index ?? text.length);
      const name = start[1];
      const prefix = mounts.get(name);
      if (prefix === undefined) {
        problems.push(`${where}: ${name} is not mounted with api.use("/prefix", ..., ${name}(ctx)) in server/src/app.ts.`);
        return;
      }
      for (const match of body.matchAll(new RegExp(`\\brouter\\.(${METHODS})\\(\\s*"([^"]+)"`, "g"))) add(match[1], joinPath(`/api${prefix}`, match[2]), where);
      for (const match of body.matchAll(new RegExp(`\\brouter\\.(${METHODS})\\((?!\\s*")`, "g"))) problems.push(`${where}: ${name} registers a route the gate cannot read: ${match[0].trim()}`);
      for (const match of body.matchAll(/\brouter\.all\(|\brouter\.route\(/g)) problems.push(`${where}: ${name} uses ${match[0]}; register each method on its own.`);
    });
  }
  return { routes, problems };
}

/** The route table in docs/api.md: `METHOD /api/path` to who may call it. */
export function documentedRoutes(apiDoc = join(root, "docs", "api.md")) {
  const problems = [];
  const routes = new Map();
  for (const line of readFileSync(apiDoc, "utf8").split("\n")) {
    const match = line.match(/^\|\s*`(GET|POST|PUT|PATCH|DELETE) (\/api\/[^`\s]*)`\s*\|\s*([^|]+?)\s*\|/);
    if (!match) continue;
    const key = `${match[1]} ${match[2]}`;
    if (!WHO.has(match[3])) problems.push(`docs/api.md: ${key} has Who "${match[3]}"; use anyone, user, operator, admin, or scan.`);
    if (routes.has(key)) problems.push(`docs/api.md lists ${key} twice.`);
    routes.set(key, match[3]);
  }
  return { routes, problems };
}

/**
 * Paths the server tests call: `agent.post(\`/api/x/${id}\`)`, query strings
 * dropped. `refused` is true when the rest of the line expects a 4xx status.
 */
export function testedCalls(testDir = join(root, "server", "test")) {
  const calls = [];
  for (const file of tsFiles(testDir)) {
    const text = stripComments(readFileSync(file, "utf8"));
    for (const match of text.matchAll(new RegExp(`\\.(${METHODS})\\(\\s*(["'\`])(/api/[^"'\`]*?)\\2`, "g"))) {
      const end = text.indexOf("\n", match.index);
      const rest = text.slice(match.index, end === -1 ? text.length : end);
      calls.push({ method: match[1].toUpperCase(), path: match[3].split("?")[0], file: relative(root, file), refused: /\.toBe\(4\d\d\)/.test(rest) });
    }
  }
  return calls;
}

/** API calls in the web app: the get/post/put/patch/del helpers, getBlob (a GET for a file), and `/api/...` links. */
export function clientCalls(clientSrc = join(root, "client", "src")) {
  const calls = [];
  const clean = (path) => path.replace(/\$\{query\(.*?\)\}/g, "").split("?")[0];
  for (const file of tsFiles(clientSrc, []).concat(tsxFiles(clientSrc))) {
    const text = stripComments(readFileSync(file, "utf8"));
    const where = relative(root, file);
    const helper = /\b(get|getBlob|post|put|patch|del)(?:<[^(]*?>)?\(\s*(["'`])(\/[^"'`]*?)\2/g;
    for (const match of text.matchAll(helper)) {
      const method = match[1] === "del" ? "DELETE" : match[1] === "getBlob" ? "GET" : match[1].toUpperCase();
      calls.push({ method, path: `/api${clean(match[3])}`, file: where });
    }
    for (const match of text.matchAll(/href=\{?(["'`])(\/api\/[^"'`]*?)\1/g)) calls.push({ method: "GET", path: clean(match[2]), file: where });
  }
  return calls;
}

function tsxFiles(dir, found = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) tsxFiles(full, found);
    else if (name.endsWith(".tsx")) found.push(full);
  }
  return found;
}

/** Does a test call such as `/api/users/${id}/unlock` hit the route `/api/users/:id/unlock`? */
export function callMatches(routePath, callPath) {
  const want = routePath.split("/");
  const got = callPath.split("/");
  if (want.length !== got.length) return false;
  return want.every((segment, i) => {
    const actual = got[i];
    if (segment.startsWith(":")) return /^\$\{[^}]+\}$/.test(actual) || /^\d+$/.test(actual);
    return segment === actual;
  });
}

function main() {
  const failures = [];
  const registered = registeredRoutes();
  const documented = documentedRoutes();
  failures.push(...registered.problems, ...documented.problems);
  if (registered.routes.size < 10) failures.push(`Only ${registered.routes.size} routes were found; the route parser is broken.`);

  for (const [key, where] of registered.routes) {
    if (!documented.routes.has(key)) failures.push(`${key} (${where}) is not in the route table in docs/api.md.`);
  }
  for (const key of documented.routes.keys()) {
    if (!registered.routes.has(key)) failures.push(`docs/api.md lists ${key}, but the server does not register it.`);
  }

  const calls = testedCalls();
  let covered = 0;
  for (const key of registered.routes.keys()) {
    const [method, path] = key.split(" ");
    const hits = calls.filter((call) => call.method === method && callMatches(path, call.path));
    if (hits.some((call) => !call.refused)) covered += 1;
    else if (hits.length > 0) failures.push(`${key} is only called by tests that expect it to be refused. Add a test of what it does.`);
    else failures.push(`${key} is not called by any server test. Add a test in server/test/ that calls it with the path written out.`);
  }

  const fromClient = clientCalls();
  if (fromClient.length < 20) failures.push(`Only ${fromClient.length} API calls were found in client/src; the client parser is broken.`);
  for (const call of fromClient) {
    const known = [...registered.routes.keys()].some((key) => {
      const [method, path] = key.split(" ");
      return method === call.method && callMatches(path, call.path);
    });
    if (!known) failures.push(`${call.file} calls ${call.method} ${call.path}, which the server does not register.`);
  }

  if (failures.length > 0) {
    console.error(`Route gate failed (${failures.length}):`);
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(1);
  }
  console.log(
    `Route gate passed: ${registered.routes.size} routes, all documented in docs/api.md and called by server tests (${covered}); ` +
      `${fromClient.length} API calls in the web app, all to registered routes.`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
