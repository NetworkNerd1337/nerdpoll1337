// A synthetic Catalyst 9300 for the polling agent's installer (#207): a real
// SSH server on 127.0.0.1 with an IOS XE command line, an SCP server, and
// application hosting as far as the installer uses it. The outputs follow
// Cisco's published samples. "Starting" the application calls `onStart` with
// the environment its run options give, and a test starts a real agent there.
import { EventEmitter } from "node:events";
import type { AddressInfo } from "node:net";
import ssh2 from "ssh2";

export const SWITCH_USER = "netadmin";
export const SWITCH_PASSWORD = "placeholder-switch-password";

export type StartedApp = { stop(): Promise<void> | void };
export type SwitchOptions = {
  port?: number;
  hostKey: string;
  model?: string;
  version?: string;
  privilege?: number;
  /** The file systems beside flash, as `show file systems` lists them. */
  ssd?: string | null;
  iox?: boolean;
  scp?: boolean;
  signed?: boolean;
  /** "exec" or "config": where this release takes `app-hosting verification disable`. */
  verificationIn?: "exec" | "config";
  appPort?: string[];
  freeMemory?: number;
  /** What IOx logs instead of installing. */
  installFails?: string;
  /** Whether the application's data outlives an uninstall. */
  keepsData?: boolean;
  onStart?: (env: Record<string, string>, fresh: boolean) => Promise<StartedApp> | StartedApp;
};

type App = { state: string; since: number; next: string; path: string };

export class FakeSwitch extends EventEmitter {
  readonly files = new Map<string, Buffer>();
  /** Every command typed, in order. */
  readonly typed: string[] = [];
  readonly log: string[] = [];
  app: App | null = null;
  appConfig: string[] | null = null;
  saved = false;
  port = 0;
  iox: boolean;
  scp: boolean;
  signed: boolean;
  appPort: string[];
  #server: ssh2.Server;
  #running: StartedApp | null = null;
  #fresh = true;
  #ioxAt = 0;
  readonly #clients = new Set<{ end(): void }>();

  constructor(readonly options: SwitchOptions) {
    super();
    this.iox = options.iox ?? false;
    this.scp = options.scp ?? false;
    this.signed = options.signed ?? false;
    this.appPort = options.appPort ?? [];
    this.#server = new ssh2.Server({ hostKeys: [options.hostKey] }, (client) => {
      this.#clients.add(client);
      // In ssh2, but not in its types.
      (client as unknown as { setNoDelay(on: boolean): void }).setNoDelay(true);
      client.on("close", () => this.#clients.delete(client));
      client.on("error", () => undefined);
      client.on("authentication", (context) => {
        if (context.method === "password" && context.username === SWITCH_USER && context.password === SWITCH_PASSWORD) context.accept();
        else context.reject(["password"]);
      });
      client.on("ready", () => {
        client.on("session", (accept) => {
          const session = accept();
          session.on("pty", (yes) => yes?.());
          session.on("shell", (yes) => this.#shell(yes()));
          session.on("exec", (yes, _no, info) => {
            const scp = /^scp -t (\S+)$/.exec(info.command);
            const stream = yes();
            if (scp && this.scp) this.#receive(stream, scp[1]!);
            else {
              stream.stderr.write("Administratively disabled.\n");
              stream.exit(1);
              stream.end();
            }
          });
        });
      });
    });
  }

  async start(): Promise<this> {
    await new Promise<void>((done) => this.#server.listen(this.options.port ?? 0, "127.0.0.1", done));
    this.port = (this.#server.address() as AddressInfo).port;
    return this;
  }

  async stop(): Promise<void> {
    await this.#running?.stop();
    for (const client of this.#clients) client.end();
    await new Promise<void>((done) => this.#server.close(() => done()));
  }

  #receive(stream: ssh2.ServerChannel, path: string): void {
    let heard = Buffer.alloc(0);
    let size = -1;
    const pieces: Buffer[] = [];
    let got = 0;
    stream.write(Buffer.from([0]));
    stream.on("data", (chunk: Buffer) => {
      let more = chunk;
      if (size < 0) {
        heard = Buffer.concat([heard, chunk]);
        const line = heard.indexOf(10);
        if (line < 0) return;
        size = Number(/^C0\d{3} (\d+) \S+$/.exec(heard.subarray(0, line).toString())?.[1] ?? -1);
        more = heard.subarray(line + 1);
        stream.write(Buffer.from([0]));
      }
      pieces.push(more);
      got += more.length;
      if (got < size + 1) return;
      this.files.set(path, Buffer.concat(pieces).subarray(0, size));
      stream.write(Buffer.from([0]));
      stream.exit(0);
      stream.end();
    });
  }

  #shell(stream: ssh2.ServerChannel): void {
    const modes: string[] = [];
    const host = "branch-access-sw1.example";
    const prompt = () => (modes.length ? `${host.slice(0, 20)}(${modes[modes.length - 1]})#` : `${host}${(this.options.privilege ?? 15) === 15 ? "#" : ">"}`);
    let line = "";
    stream.write(`\r\nAuthorized use only. Contact noc@example.com\r\n\r\n${prompt()}`);
    let queue = Promise.resolve();
    stream.on("data", (chunk: Buffer) => {
      for (const char of chunk.toString("utf8")) {
        if (char !== "\n" && char !== "\r") {
          line += char;
          continue;
        }
        const command = line;
        line = "";
        queue = queue.then(async () => {
          const answer = await this.#answer(command, modes);
          stream.write(`${command}\r\n${answer.replace(/\n/g, "\r\n")}${answer && !answer.endsWith("\n") ? "\r\n" : ""}${prompt()}`);
        });
      }
    });
  }

  /** Applications change state a moment after the command, as on a switch. */
  #settle(): void {
    if (!this.app || !this.app.next || Date.now() < this.app.since + 30) return;
    if (this.app.next === "GONE") this.app = null;
    else {
      this.app.state = this.app.next;
      this.app.next = "";
    }
  }

  #to(state: string): void {
    this.app!.next = state;
    this.app!.since = Date.now();
  }

  async #answer(command: string, modes: string[]): Promise<string> {
    this.typed.push(command);
    this.#settle();
    const invalid = "              ^\n% Invalid input detected at '^' marker.\n";
    if (modes.length) return this.#configure(command, modes, invalid);
    if (/^terminal (length|width) \d+$/.test(command)) return "";
    if (command === "configure terminal") {
      if ((this.options.privilege ?? 15) !== 15) return invalid;
      modes.push("config");
      return "Enter configuration commands, one per line.  End with CNTL/Z.";
    }
    const show = this.#show(command);
    if (show !== null) return show;
    if (command === "write memory") {
      this.saved = true;
      return "Building configuration...\n[OK]";
    }
    if (command === "app-hosting verification disable") {
      if (this.options.verificationIn === "config") return invalid;
      this.signed = false;
      return "";
    }
    const remove = /^delete \/force (\S+)$/.exec(command);
    if (remove) return this.files.delete(remove[1]!) ? "" : `%Error deleting ${remove[1]} (No such file or directory)`;
    const install = /^app-hosting install appid nerdpoll package (\S+)$/.exec(command);
    if (install) {
      if (!this.files.has(install[1]!)) return "% Error: package not found";
      if (this.options.installFails) this.log.push(`*Jan  1 00:00:00.000: %IM-3-INSTALL_MSG: Switch 1 R0/0: ioxman: app-hosting: Install failed: nerdpoll: ${this.options.installFails}`);
      else {
        this.app = { state: "INSTALLING", since: 0, next: "", path: install[1]! };
        this.#to("DEPLOYED");
      }
      return `Installing package '${install[1]}' for 'nerdpoll'. Use 'show app-hosting list' for progress.`;
    }
    const act = /^app-hosting (activate|start|stop|deactivate|uninstall) appid nerdpoll$/.exec(command)?.[1];
    if (!act) return invalid;
    if (!this.app) return "% Error: The process for the command is not responding or is otherwise unavailable";
    const wanted = { activate: ["DEPLOYED", "ACTIVATED"], start: ["ACTIVATED", "RUNNING"], stop: ["RUNNING", "STOPPED"], deactivate: ["STOPPED", "DEPLOYED"], uninstall: ["DEPLOYED", "GONE"] }[act]!;
    if (this.app.state !== wanted[0] && !(act === "deactivate" && this.app.state === "ACTIVATED")) return `% Error: nerdpoll is ${this.app.state}`;
    if (act === "start") {
      this.#running = (await this.options.onStart?.(this.environment(), this.#fresh)) ?? null;
      this.#fresh = false;
    }
    if (act === "stop") {
      await this.#running?.stop();
      this.#running = null;
    }
    if (act === "uninstall" && !this.options.keepsData) this.#fresh = true;
    this.#to(wanted[1]!);
    if (act === "uninstall") return "Uninstalling 'nerdpoll'. Use 'show app-hosting list' for progress.";
    return `nerdpoll ${act === "stop" ? "stopped" : `${act}${act.endsWith("e") ? "d" : "ed"}`} successfully\nCurrent state is: ${wanted[1]}`;
  }

  /** The -e options of the run options, joined as IOS XE joins them. */
  environment(): Record<string, string> {
    const options = (this.appConfig ?? []).map((line) => /^\s*run-opts \d+ "(.*)"$/.exec(line)?.[1]).filter((text) => text !== undefined);
    if (options.some((option) => option.length > 235)) throw new Error("A run option is longer than IOS XE takes.");
    return Object.fromEntries([...options.join(" ").matchAll(/-e (\w+)=(\S+)/g)].map((match) => [match[1]!, match[2]!]));
  }

  #configure(command: string, modes: string[], invalid: string): string {
    const line = command.trim();
    const mode = modes[modes.length - 1]!;
    if (line === "end") {
      modes.length = 0;
      return "";
    }
    if (line === "exit") {
      modes.pop();
      return "";
    }
    const enter = (next: string) => {
      modes.push(next);
      this.appConfig?.push(line);
      return "";
    };
    const keep = () => {
      this.appConfig?.push(line);
      return "";
    };
    if (mode === "config") {
      if (line === "iox") {
        if (!this.iox) this.#ioxAt = Date.now() + 60;
        this.iox = true;
        return "";
      }
      if (line === "ip scp server enable") this.scp = true;
      else if (line === "no ip scp server enable") this.scp = false;
      else if (line === "app-hosting verification disable" && this.options.verificationIn === "config") this.signed = false;
      else if (/^interface AppGigabitEthernet1\/0\/1$/.test(line)) modes.push("config-if");
      else if (line === "app-hosting appid nerdpoll") {
        this.appConfig ??= [];
        modes.push("config-app-hosting");
      } else if (line === "no app-hosting appid nerdpoll") this.appConfig = null;
      else return invalid;
      return "";
    }
    if (mode === "config-if") {
      if (!line.startsWith("switchport ")) return invalid;
      this.appPort.push(line);
      return "";
    }
    if (mode === "config-app-hosting") {
      if (line === "app-vnic AppGigabitEthernet trunk") return enter("config-config-app-hosting-trunk");
      if (line === "app-vnic management guest-interface 0") return enter("config-app-hosting-mgmt-gateway");
      if (line === "app-resource docker") return enter("config-app-hosting-docker");
      if (line === "no app-resource docker") {
        this.appConfig = this.appConfig!.filter((each) => !each.startsWith("run-opts") && each !== "app-resource docker");
        return "";
      }
      if (line === "app-resource profile custom") return enter("config-app-resource-profile-custom");
      return /^(app-default-gateway [\d.]+ guest-interface 0|name-server0 [\d.]+)$/.test(line) ? keep() : invalid;
    }
    if (mode === "config-config-app-hosting-trunk" && /^vlan \d+ guest-interface 0$/.test(line)) return enter("config-config-app-hosting-vlan-access-ip");
    if (/vlan-access-ip|mgmt-gateway/.test(mode) && /^guest-ipaddress [\d.]+ netmask [\d.]+$/.test(line)) return keep();
    if (mode === "config-app-hosting-docker" && /^run-opts ([1-9]|[12]\d|30) ".{1,235}"$/.test(line)) return keep();
    if (mode === "config-app-resource-profile-custom" && /^(cpu|memory|persist-disk|vcpu) \d+$/.test(line)) return keep();
    return invalid;
  }

  #show(command: string): string | null {
    const { model = "C9300-48UXM", version = "17.12.4", privilege = 15, ssd = "usbflash1:", freeMemory = 2048 } = this.options;
    switch (command) {
      case "show privilege":
        return `Current privilege level is ${privilege}`;
      case "show version":
        return `Cisco IOS XE Software, Version ${version}\nCisco IOS Software [Dublin], Catalyst L3 Switch Software (CAT9K_IOSXE), Version ${version}, RELEASE SOFTWARE (fc1)\n\nbranch-access-sw1 uptime is 3 weeks, 2 days, 4 hours, 11 minutes\n\ncisco ${model} (X86) processor with 1331521K/6147K bytes of memory.\nProcessor board ID FOC0000X000\nModel Number                       : ${model}\nSystem Serial Number               : FOC0000X000`;
      case "show file systems":
        return `File Systems:\n\n       Size(b)       Free(b)      Type  Flags  Prefixes\n             -             -    opaque     rw   system:\n*  11353194496    9380405248      disk     rw   flash:\n${ssd ? `  118014062592  105824313344      disk     rw   ${ssd}\n` : ""}       2097152       2048392     nvram     rw   nvram:`;
      case "show running-config | include ^iox|^ip scp server enable|^app-hosting appid":
        return [this.iox && "iox", this.scp && "ip scp server enable", this.appConfig && "app-hosting appid nerdpoll"].filter(Boolean).join("\n");
      case "show running-config | section ^interface AppGigabitEthernet":
        return model.startsWith("C9300") ? `interface AppGigabitEthernet1/0/1\n${this.appPort.map((line) => ` ${line}\n`).join("")}` : "";
      case "show vlan brief":
        return "\nVLAN Name                             Status    Ports\n---- -------------------------------- --------- -------------------------------\n1    default                          active    Gi1/0/1, Gi1/0/2\n10   MANAGEMENT                       active    \n1002 fddi-default                     act/unsup ";
      case "show iox-service":
        return `\nIOx Infrastructure Summary:\n---------------------------\nIOx service (CAF)              : ${this.iox && Date.now() >= this.#ioxAt ? "Running" : "Not Running"} \nIOx service (HA)               : Not Supported \nLibvirtd   5.5.0               : Running\nDockerd    v19.03.13-ce        : ${this.iox ? "Running" : "Not Running"}`;
      case "show app-hosting infra":
        return `IOX version: 2.4.0.0\nApp signature verification: ${this.signed ? "enabled" : "disabled"}`;
      case "show app-hosting resource":
        return `Disk space:\n  Total: 115300 MB\n  Available: 111282 MB\nMemory:\n  Total: 2048 MB\n  Available: ${freeMemory} MB\nCPU:\n  Total: 7400 units\n  Available: 7400 units`;
      case "show app-hosting list":
        return this.app ? `App id                                   State\n---------------------------------------------------------\nnerdpoll                                 ${this.app.state}` : "No App found";
      default:
        return command.startsWith("show logging | include app-hosting") ? this.log.join("\n") : null;
    }
  }
}
