import { z, type ZodType } from "zod";
import { CATALOG, type CatalogRoute } from "./catalog.js";

/**
 * GET /api/openapi.json: the API as an OpenAPI 3.1 document. Routes, who may call each, and what each does come from
 * docs/api.md; parameters and bodies from the zod schemas the routes check requests with, so the document cannot ask
 * for something else than the server does. Answers are described in words only: docs/api.md has their fields.
 */

type JsonSchema = Record<string, unknown> & { properties?: Record<string, JsonSchema>; required?: string[] };

/** The routes an API token never reaches, whatever its role; docs/api.md says so, and routes.test.ts checks it. */
export function tokenMayCall(method: string, path: string): boolean {
  const reads = method === "GET";
  if (path === "/api/auth/me") return true;
  if (/^\/api\/(auth|profile|settings\/oidc)(\/|$)/.test(path)) return false;
  if (/^\/api\/(users|tokens)(\/|$)/.test(path)) return reads;
  if (/^\/api\/agents(\/|$)/.test(path)) return reads && (path === "/api/agents" || path === "/api/agents/package");
  if (/^\/api\/cluster(\/|$)/.test(path)) return reads || path === "/api/cluster/switchover";
  return true;
}

function jsonSchema(schema: ZodType): JsonSchema {
  const out = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as JsonSchema;
  delete out.$schema;
  return out;
}

/** The type of what a route answers with, by its path: JSON unless the path names a file. */
function answerType(path: string): string {
  if (path.endsWith(".csv")) return "text/csv";
  if (path.endsWith(".txt") || path === "/api/metrics" || path.endsWith("/source") || path.endsWith("/download")) return "text/plain";
  if (path.endsWith("/pem")) return "application/x-pem-file";
  if (path === "/api/crypto/cbom" || path.endsWith("/:id/cbom")) return "application/vnd.cyclonedx+json";
  if (path.endsWith("/picture")) return "image/*";
  if (path === "/api/agents/package") return "application/x-tar";
  return "application/json";
}

/** `GET /api/devices/:id/configs` is getDevicesByIdConfigs. */
function operationId(route: CatalogRoute): string {
  const words = route.path
    .replace(/^\/api\//, "")
    .split(/[/.-]/)
    .map((part) => (part.startsWith(":") ? `by-${part.slice(1)}` : part))
    .flatMap((part) => part.split("-"));
  return route.method.toLowerCase() + words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("");
}

/** A path parameter is a number, but for a policy and for a cluster's nodes and join tokens. */
function pathParameter(name: string, path: string): JsonSchema {
  if (path.startsWith("/api/crypto/cbom/policies/")) return { type: "string", enum: ["nist", "cnsa", "own"] };
  if (path.startsWith("/api/cluster/")) return { type: "string" };
  return { type: "integer", minimum: 1, description: name === "configId" ? "The backup's id." : undefined };
}

function parameters(route: CatalogRoute): unknown[] {
  const inPath = [...route.path.matchAll(/:(\w+)/g)].map(([, name]) => ({ name, in: "path", required: true, schema: pathParameter(name!, route.path) }));
  if (!route.query) return inPath;
  const { properties = {}, required = [] } = jsonSchema(route.query);
  return [...inPath, ...Object.entries(properties).map(([name, schema]) => ({ name, in: "query", required: required.includes(name), ...(schema.description ? { description: schema.description } : {}), schema }))];
}

function requestBody(route: CatalogRoute): unknown {
  if (route.path === "/api/mcp" && route.method === "POST") return { required: true, content: { "application/json": { schema: { type: "object", description: "One JSON-RPC 2.0 message." } } } };
  if (route.path === "/api/crypto/cbom/imports" && route.method === "POST") return { required: true, content: { "application/json": { schema: { type: "object", description: "The CycloneDX file itself." } } } };
  return route.body ? { required: !route.bodyOptional, content: { "application/json": { schema: jsonSchema(route.body) } } } : undefined;
}

function operation(route: CatalogRoute) {
  const byToken = tokenMayCall(route.method, route.path);
  const body = requestBody(route);
  const error = (description: string) => ({ description, content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } });
  return {
    operationId: operationId(route),
    tags: [route.tag],
    summary: route.summary.length <= 120 ? route.summary : `${route.summary.slice(0, 119).replace(/\s+\S*$/, "")}…`,
    description: route.summary,
    "x-who": route.who,
    security: route.who === "anyone" ? [] : [...(byToken ? [{ apiToken: [] }] : []), { session: [] }],
    parameters: parameters(route),
    ...(body ? { requestBody: body } : {}),
    responses: {
      "2XX": { description: "Done.", content: { [answerType(route.path)]: {} } },
      ...(route.who === "anyone" ? {} : { "401": error("Not signed in, or the API token is not valid."), "403": error(byToken ? "The role does not allow this." : "The role does not allow this, or the call came with an API token.") }),
      default: error("Refused. code says why."),
    },
  };
}

function build() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of CATALOG) {
    const path = route.path.replace(/:(\w+)/g, "{$1}");
    (paths[path] ??= {})[route.method.toLowerCase()] = operation(route);
  }
  return {
    paths,
    tags: [...new Set(CATALOG.map((route) => route.tag))].map((name) => ({ name })),
    components: {
      securitySchemes: {
        apiToken: { type: "http", scheme: "bearer", description: "An API token, np_ and 43 characters, made on the API tokens page." },
        session: { type: "apiKey", in: "cookie", name: "nerdpoll_session", description: "The session cookie POST /api/auth/login sets." },
      },
      schemas: {
        Error: {
          type: "object",
          required: ["error", "code"],
          properties: {
            error: { type: "string", description: "What went wrong, in words." },
            code: { type: "string", description: "What went wrong, for a program: invalid, forbidden, not_found, and so on." },
            details: { description: "More, such as fields: each field that was refused, and why." },
          },
        },
      },
    },
  };
}

let built: ReturnType<typeof build> | undefined;

export function openApiDocument(version: string) {
  built ??= build();
  return {
    openapi: "3.1.0",
    info: {
      title: "NerdPoll1337 API",
      version,
      description:
        "The API of this NerdPoll. x-who on each operation says who may call it: anyone; user, any signed-in user or API token; scan, an administrator, a scan or admin token, or a viewer when Settings allows it; admin, an administrator or an admin token. A route that lists only the session scheme refuses API tokens. The API is not versioned and may change between releases.",
    },
    servers: [{ url: "/" }],
    ...built,
  };
}
