import { describe, expect, it } from "vitest";
import { restartGuide, WAYS, wayOf, type RestartStep } from "../src/lib/restart";
import installPage from "../../docs/install.md?raw";
import httpsPage from "../../docs/https.md?raw";
import composeFile from "../../compose.yaml?raw";

const section = (page: string, from: string, to: string) => page.slice(page.indexOf(`\n${from}\n`), page.indexOf(`\n${to}\n`, page.indexOf(`\n${from}\n`)));
const commands = (steps: RestartStep[]) => steps.flatMap((step) => [step.code, step.windows].filter((code) => code !== undefined));

describe("restart help", () => {
  it("opens on the way this NerdPoll runs", () => {
    expect([wayOf("docker"), wayOf("service"), wayOf("terminal"), wayOf(undefined)]).toEqual(["compose", "service", "terminal", "compose"]);
  });

  it("shows the commands docs/install.md and docs/https.md show", () => {
    const install = section(installPage, "## Restart NerdPoll", "## First sign-in");
    const rescue = section(httpsPage, "### If you cannot get in over HTTPS", "## The CA certificates NerdPoll trusts");
    for (const { id } of WAYS) {
      const guide = restartGuide(id);
      for (const code of commands([...guide.restart, ...guide.change])) expect(install, `${id} in docs/install.md`).toContain(`\n${code}\n\`\`\``);
      // The way back can end with a plain npm start, which the page gives in a sentence.
      for (const code of commands(guide.rescue)) expect(rescue, `${id} in docs/https.md`).toContain(code === "npm start" ? "`npm start`" : `\n${code}\n\`\`\``);
      for (const row of guide.keeps ?? []) expect(install.replaceAll("`", ""), `${id}: what ${row.command} keeps`).toContain(`| ${row.command} | ${row.container} | ${row.data} |`);
    }
  });

  it("sets a variable with a command that makes a new container, never with a restart", () => {
    for (const id of ["compose", "docker"] as const) {
      const guide = restartGuide(id);
      const [rescue] = guide.rescue;
      for (const code of [rescue!.code!, rescue!.windows!, commands(guide.change).join("\n")]) {
        expect(code).toMatch(id === "compose" ? /docker compose up -d$/ : /docker run -d/);
        expect(code).not.toMatch(/\brestart nerdpoll|compose restart/);
      }
    }
  });

  it("relies on a line compose.yaml has", () => {
    expect(restartGuide("compose").rescue[0]!.text).toContain("NERDPOLL_HTTPS: ${NERDPOLL_HTTPS:-}");
    expect(composeFile).toContain("      NERDPOLL_HTTPS: ${NERDPOLL_HTTPS:-}");
  });
});
