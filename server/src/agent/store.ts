/** The agents NerdPoll installed on devices itself (#207): where, how, and what was done. */
import { nowIso, type Database } from "../db/database.js";
import type { AgentSettings } from "./iosxe.js";

export type InstallAction = "install" | "update" | "remove";
export type InstallRow = {
  id: number;
  node_id: string;
  name: string;
  platform: string;
  address: string;
  ssh_credential_id: number | null;
  host_key: string;
  device: string;
  settings: string;
  /** The package on the device's storage, as the device names it. */
  file: string;
  join_token: string;
  version: string;
  status: "working" | "installed" | "failed";
  action: InstallAction;
  error: string;
  log: string;
  started_by: string;
  started_at: string;
  finished_at: string | null;
};

const MAX_LOG = 256 * 1024;

export class InstallStore {
  constructor(private readonly db: Database) {}

  list(): InstallRow[] {
    return this.db.all<InstallRow>("SELECT * FROM agent_installs ORDER BY name COLLATE NOCASE, id");
  }

  byId(id: number): InstallRow | undefined {
    return this.db.get<InstallRow>("SELECT * FROM agent_installs WHERE id = ?", [id]);
  }

  byAddress(address: string): InstallRow | undefined {
    return this.db.get<InstallRow>("SELECT * FROM agent_installs WHERE address = ?", [address]);
  }

  /** Start an installation. One that failed on the same device before gives way. */
  add(row: { name: string; platform: string; address: string; credentialId: number; hostKey: string; device: string; settings: AgentSettings; startedBy: string }): InstallRow {
    this.db.run("DELETE FROM agent_installs WHERE address = ? AND status = 'failed'", [row.address]);
    const { lastInsertRowid } = this.db.run(
      "INSERT INTO agent_installs (name, platform, address, ssh_credential_id, host_key, device, settings, status, action, started_by, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'working', 'install', ?, ?)",
      [row.name, row.platform, row.address, row.credentialId, row.hostKey, row.device, JSON.stringify(row.settings), row.startedBy, nowIso()],
    );
    return this.byId(Number(lastInsertRowid))!;
  }

  begin(id: number, action: InstallAction, by: string, credentialId: number, settings: AgentSettings): InstallRow {
    this.db.run("UPDATE agent_installs SET status = 'working', action = ?, error = '', log = '', started_by = ?, started_at = ?, finished_at = NULL, ssh_credential_id = ?, settings = ? WHERE id = ?", [action, by, nowIso(), credentialId, JSON.stringify(settings), id]);
    return this.byId(id)!;
  }

  note(id: number, fields: Partial<Pick<InstallRow, "file" | "join_token" | "version" | "node_id">>): void {
    for (const [column, value] of Object.entries(fields) as [keyof typeof fields, string][]) {
      if (!["file", "join_token", "version", "node_id"].includes(column)) continue;
      this.db.run(`UPDATE agent_installs SET ${column} = ? WHERE id = ?`, [value, id]);
    }
  }

  log(id: number, line: string): void {
    this.db.run("UPDATE agent_installs SET log = substr(log || ?, ?) WHERE id = ?", [`${line}\n`, -MAX_LOG, id]);
  }

  finish(id: number, error = ""): void {
    this.db.run("UPDATE agent_installs SET status = ?, error = ?, finished_at = ? WHERE id = ?", [error ? "failed" : "installed", error, nowIso(), id]);
  }

  remove(id: number): void {
    this.db.run("DELETE FROM agent_installs WHERE id = ?", [id]);
  }

  /** What was under way when NerdPoll stopped, or when another master took over. */
  closeInterrupted(): number {
    return this.db.run("UPDATE agent_installs SET status = 'failed', error = 'NerdPoll stopped while it worked on the switch. Look at the log for how far it came, then remove the agent and install it again.', finished_at = ? WHERE status = 'working'", [nowIso()]).changes;
  }
}
