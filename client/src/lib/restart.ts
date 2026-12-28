// When NerdPoll needs a restart and when it does not, and the commands for each way of running it (#226).
// docs/install.md and docs/https.md show the same ones: client/test/restart.test.ts fails when they differ.
import type { GuideStep } from "./https";

/** How the server says it runs. It cannot tell Docker Compose from plain docker. */
export type RunsAs = "docker" | "service" | "terminal";
export type Way = "compose" | "docker" | "service" | "terminal";

export const WAYS: { id: Way; label: string }[] = [
  { id: "compose", label: "Docker Compose" },
  { id: "docker", label: "Docker" },
  { id: "service", label: "Linux service" },
  { id: "terminal", label: "Node.js in a terminal" },
];

export const wayOf = (runs: RunsAs | undefined): Way => (runs === "service" || runs === "terminal" ? runs : "compose");

/** What counts at once, and what is read only as NerdPoll starts. */
export const AT_ONCE = ["Turning HTTPS on or off", "A new certificate in place of the old one", "A CA certificate added or removed"];
export const AT_START = ["An environment variable, such as NERDPOLL_HTTPS", "The port or the address NerdPoll listens on"];

/** The same step in Windows PowerShell, when it differs. */
export type RestartStep = GuideStep & { windows?: string };
/** What a command does to the container and to the data. */
export type Keeps = { command: string; container: string; data: string; danger?: boolean };
export type RestartGuide = {
  where: string;
  restart: RestartStep[];
  /** A changed variable or port. */
  change: RestartStep[];
  /** Back to plain HTTP, when nobody gets in over HTTPS. */
  rescue: RestartStep[];
  keeps?: Keeps[];
  note?: string;
};

const FIX: GuideStep = { title: "Put it right", text: "Open NerdPoll at its http:// address and sign in. On the HTTPS card, replace the certificate with one that works, or turn HTTPS off." };
const RUN = ["docker run -d --name nerdpoll1337 --restart unless-stopped \\", "  -p 127.0.0.1:8790:8790 -v nerdpoll-data:/data \\"];
const IMAGE = "  ghcr.io/networknerd1337/nerdpoll1337:latest";
const DROP_IN = "/etc/systemd/system/nerdpoll.service.d";

const GUIDES: Record<Way, RestartGuide> = {
  compose: {
    where: "Run these in the folder that holds compose.yaml.",
    restart: [{ title: "Restart the container", text: "It keeps the container and the data. docker compose stop and docker compose start do the same in two steps.", code: "docker compose restart" }],
    change: [
      {
        title: "Start it with the new setting",
        text: "First change compose.yaml or the .env file next to it. This command then makes a new container and keeps the data. A restart, or a stop and start, would go on with the old setting.",
        code: "docker compose up -d",
      },
    ],
    rescue: [
      {
        title: "Start NerdPoll on plain HTTP",
        text: "This adds a line to the .env file. compose.yaml must have the line NERDPOLL_HTTPS: ${NERDPOLL_HTTPS:-} under environment. A file from release 1.2.1 or older does not: add it.",
        code: "printf '\\nNERDPOLL_HTTPS=off\\n' >> .env\ndocker compose up -d",
        windows: 'Add-Content .env "`nNERDPOLL_HTTPS=off"\ndocker compose up -d',
      },
      FIX,
      { title: "Let HTTPS work again", text: "Delete the line NERDPOLL_HTTPS=off from the .env file, then run this.", code: "docker compose up -d" },
    ],
    keeps: [
      { command: "docker compose restart", container: "Kept", data: "Kept" },
      { command: "docker compose stop, then start", container: "Kept", data: "Kept" },
      { command: "docker compose up -d", container: "New, if a setting changed", data: "Kept" },
      { command: "docker compose down", container: "Deleted. up -d makes a new one", data: "Kept in the volume nerdpoll-data" },
      { command: "docker compose down -v", container: "Deleted", data: "Deleted for good", danger: true },
    ],
    note: "In Docker Desktop, the restart, stop, and start buttons under Containers do the same as the first two. A changed setting needs docker compose up -d there too.",
  },
  docker: {
    where: "For a container started with docker run. Put its name in place of nerdpoll1337, if you gave it another.",
    restart: [{ title: "Restart the container", text: "It keeps the container and the data. docker stop and docker start do the same in two steps.", code: "docker restart nerdpoll1337" }],
    change: [
      {
        title: "See where the data is",
        text: "It must name a volume or a folder for /data. If it does not, the data is lost with the container: make a backup first.",
        code: "docker inspect --format '{{json .Mounts}}' nerdpoll1337",
      },
      { title: "Put the old container aside", text: "A container keeps the settings it was made with, so a new setting needs a new container.", code: "docker stop nerdpoll1337\ndocker rename nerdpoll1337 nerdpoll1337-old" },
      {
        title: "Make a new one with the setting",
        text: "Use the options you started NerdPoll with, and change the one you need: -e for a variable, -p for the port. Once it works, docker rm nerdpoll1337-old deletes the old one.",
        code: [...RUN, IMAGE].join("\n"),
        windows: [...RUN, IMAGE].join("\n").replaceAll(" \\\n", " `\n"),
      },
    ],
    rescue: [
      {
        title: "Start NerdPoll on plain HTTP",
        text: "The old container is put aside, and a new one uses the same data. Use the options you started NerdPoll with, and add -e NERDPOLL_HTTPS=off.",
        code: ["docker stop nerdpoll1337", "docker rename nerdpoll1337 nerdpoll1337-old", ...RUN, "  -e NERDPOLL_HTTPS=off \\", IMAGE].join("\n"),
        windows: ["docker stop nerdpoll1337", "docker rename nerdpoll1337 nerdpoll1337-old", ...RUN, "  -e NERDPOLL_HTTPS=off \\", IMAGE].join("\n").replaceAll(" \\\n", " `\n"),
      },
      FIX,
      { title: "Go back to the old container", text: "It does not have the variable, so HTTPS works again.", code: "docker stop nerdpoll1337\ndocker rm nerdpoll1337\ndocker rename nerdpoll1337-old nerdpoll1337\ndocker start nerdpoll1337" },
    ],
    keeps: [
      { command: "docker restart", container: "Kept", data: "Kept" },
      { command: "docker stop, then docker start", container: "Kept", data: "Kept" },
      { command: "docker rm", container: "Deleted", data: "Kept, when it is in a named volume or a folder" },
      { command: "docker volume rm nerdpoll-data", container: "Kept", data: "Deleted for good", danger: true },
    ],
  },
  service: {
    where: "For NerdPoll under systemd, with the service named nerdpoll as in the installation guide.",
    restart: [{ title: "Restart the service", text: "The data stays where it is.", code: "sudo systemctl restart nerdpoll" }],
    change: [
      { title: "Change the setting", text: "An editor opens. Under [Service], write one line for each variable, such as Environment=PORT=8443, and save.", code: "sudo systemctl edit nerdpoll" },
      { title: "Restart the service", text: "It reads the new settings as it starts.", code: "sudo systemctl restart nerdpoll" },
    ],
    rescue: [
      {
        title: "Start NerdPoll on plain HTTP",
        text: "This puts the variable in a small file beside the service's own.",
        code: `sudo mkdir -p ${DROP_IN}\nprintf '[Service]\\nEnvironment=NERDPOLL_HTTPS=off\\n' |\n  sudo tee ${DROP_IN}/https-off.conf\nsudo systemctl daemon-reload\nsudo systemctl restart nerdpoll`,
      },
      FIX,
      { title: "Let HTTPS work again", text: "Delete the file, and restart.", code: `sudo rm ${DROP_IN}/https-off.conf\nsudo systemctl daemon-reload\nsudo systemctl restart nerdpoll` },
    ],
  },
  terminal: {
    where: "Run these in NerdPoll's project folder.",
    restart: [
      {
        title: "Stop it",
        text: "Press Ctrl+C in the window it runs in, or run this in any other. It waits until NerdPoll has finished. If you start NerdPoll with NERDPOLL_DATA_DIR, set it here too.",
        code: "npm stop",
      },
      { title: "Start it again", text: "The data stays in the data folder. npm restart does both steps in one.", code: "npm start" },
    ],
    change: [
      {
        title: "Start it with the new setting",
        text: "Stop it first. The variable stands in front of the command, and counts for this start only. Set it each time, or run NerdPoll as a service.",
        code: "PORT=8443 npm start",
        windows: '$env:PORT = "8443"\nnpm start',
      },
    ],
    rescue: [
      { title: "Start NerdPoll on plain HTTP", text: "Stop it first, with Ctrl+C or npm stop.", code: "NERDPOLL_HTTPS=off npm start", windows: '$env:NERDPOLL_HTTPS = "off"\nnpm start' },
      FIX,
      { title: "Let HTTPS work again", text: "Stop it, and start it without the variable.", code: "npm start", windows: "Remove-Item Env:NERDPOLL_HTTPS\nnpm start" },
    ],
    note: "Started by another program, such as launchd or pm2? Set the variable and restart NerdPoll there.",
  },
};

export const restartGuide = (way: Way): RestartGuide => GUIDES[way];
