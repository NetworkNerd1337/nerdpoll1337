/**
 * Schema migrations, applied in order inside one transaction each.
 * Never edit a released migration. Add a new one at the end.
 * `rebuild` runs the migration with foreign keys off, for one that rebuilds a
 * table: create new_X, copy, drop X, rename new_X to X, recreate its indexes.
 */
export const MIGRATIONS: { id: number; name: string; sql: string; rebuild?: boolean }[] = [
  {
    id: 1,
    name: "initial schema",
    sql: `
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
  is_builtin INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0,
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  password_changed_at TEXT,
  mfa_enabled INTEGER NOT NULL DEFAULT 0,
  mfa_secret_enc TEXT,
  mfa_pending_secret_enc TEXT,
  mfa_last_counter INTEGER,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX users_one_builtin ON users (is_builtin) WHERE is_builtin = 1;

CREATE TABLE recovery_codes (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX recovery_codes_user ON recovery_codes (user_id);

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('session', 'mfa_pending')),
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT ''
);
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  user_id INTEGER,
  username TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT ''
);
CREATE INDEX audit_at ON audit_log (at);

CREATE TABLE credentials (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  kind TEXT NOT NULL CHECK (kind IN ('snmp_v2c', 'snmp_v3', 'ssh')),
  description TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  snmp_level TEXT,
  auth_protocol TEXT,
  priv_protocol TEXT,
  snmp_context TEXT NOT NULL DEFAULT '',
  secret_enc TEXT,
  auth_key_enc TEXT,
  priv_key_enc TEXT,
  private_key_enc TEXT,
  passphrase_enc TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE mibs (
  id INTEGER PRIMARY KEY,
  module_name TEXT NOT NULL UNIQUE,
  file_name TEXT NOT NULL,
  source TEXT NOT NULL,
  object_count INTEGER NOT NULL DEFAULT 0,
  imported_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE networks (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  site TEXT NOT NULL DEFAULT '',
  targets TEXT NOT NULL,
  exclusions TEXT NOT NULL DEFAULT '',
  snmp_credential_ids TEXT NOT NULL DEFAULT '[]',
  ssh_credential_ids TEXT NOT NULL DEFAULT '[]',
  ssh_mode TEXT NOT NULL DEFAULT 'off' CHECK (ssh_mode IN ('off', 'fallback', 'always')),
  snmp_port INTEGER NOT NULL DEFAULT 161,
  snmp_timeout_ms INTEGER NOT NULL DEFAULT 2000,
  snmp_retries INTEGER NOT NULL DEFAULT 1,
  concurrency INTEGER NOT NULL DEFAULT 32,
  crawl_neighbors INTEGER NOT NULL DEFAULT 0,
  crawl_scope TEXT NOT NULL DEFAULT '',
  crawl_depth INTEGER NOT NULL DEFAULT 2,
  schedule_enabled INTEGER NOT NULL DEFAULT 0,
  schedule_minutes INTEGER NOT NULL DEFAULT 1440,
  next_run_at TEXT,
  last_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE scan_runs (
  id INTEGER PRIMARY KEY,
  network_id INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
  trigger TEXT NOT NULL CHECK (trigger IN ('manual', 'schedule')),
  requested_by TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
  started_at TEXT,
  finished_at TEXT,
  hosts_total INTEGER NOT NULL DEFAULT 0,
  hosts_done INTEGER NOT NULL DEFAULT 0,
  devices_found INTEGER NOT NULL DEFAULT 0,
  devices_new INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  log TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX scan_runs_network ON scan_runs (network_id, id);

CREATE TABLE devices (
  id INTEGER PRIMARY KEY,
  network_id INTEGER REFERENCES networks (id) ON DELETE SET NULL,
  management_ip TEXT NOT NULL UNIQUE,
  hostname TEXT NOT NULL DEFAULT '',
  sys_name TEXT NOT NULL DEFAULT '',
  sys_descr TEXT NOT NULL DEFAULT '',
  sys_object_id TEXT NOT NULL DEFAULT '',
  sys_object_name TEXT NOT NULL DEFAULT '',
  sys_location TEXT NOT NULL DEFAULT '',
  sys_contact TEXT NOT NULL DEFAULT '',
  uptime_seconds INTEGER,
  vendor TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  os_version TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  serial TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  site TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'up' CHECK (status IN ('up', 'unreachable')),
  snmp_credential_id INTEGER REFERENCES credentials (id) ON DELETE SET NULL,
  ssh_credential_id INTEGER REFERENCES credentials (id) ON DELETE SET NULL,
  snmp_version TEXT NOT NULL DEFAULT '',
  ssh_host_key TEXT NOT NULL DEFAULT '',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  last_polled_at TEXT NOT NULL,
  last_scan_run_id INTEGER
);
CREATE INDEX devices_network ON devices (network_id);
CREATE INDEX devices_sys_name ON devices (sys_name COLLATE NOCASE);

CREATE TABLE interfaces (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  if_index INTEGER NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  descr TEXT NOT NULL DEFAULT '',
  alias TEXT NOT NULL DEFAULT '',
  if_type INTEGER,
  mtu INTEGER,
  speed_mbps INTEGER,
  mac TEXT NOT NULL DEFAULT '',
  admin_status TEXT NOT NULL DEFAULT '',
  oper_status TEXT NOT NULL DEFAULT '',
  ipv4 TEXT NOT NULL DEFAULT '[]',
  UNIQUE (device_id, if_index)
);

CREATE TABLE neighbors (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  protocol TEXT NOT NULL CHECK (protocol IN ('cdp', 'lldp')),
  source TEXT NOT NULL CHECK (source IN ('snmp', 'ssh')),
  local_interface TEXT NOT NULL DEFAULT '',
  remote_name TEXT NOT NULL DEFAULT '',
  remote_interface TEXT NOT NULL DEFAULT '',
  remote_platform TEXT NOT NULL DEFAULT '',
  remote_ip TEXT NOT NULL DEFAULT '',
  remote_chassis_id TEXT NOT NULL DEFAULT '',
  remote_capabilities TEXT NOT NULL DEFAULT ''
);
CREATE INDEX neighbors_device ON neighbors (device_id);

CREATE TABLE consumers (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('nerdgram')),
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  base_url TEXT NOT NULL,
  token_enc TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  auto_sync INTEGER NOT NULL DEFAULT 0,
  folder TEXT NOT NULL DEFAULT 'NerdPoll',
  view TEXT NOT NULL DEFAULT 'l2' CHECK (view IN ('l2', 'l3', 'layered')),
  last_sync_at TEXT,
  last_sync_status TEXT NOT NULL DEFAULT '',
  last_sync_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`,
  },
  {
    id: 2,
    name: "SSH discovery, IPv6 addresses, neighbor address sources, routing peers",
    sql: `
ALTER TABLE networks ADD COLUMN ssh_discovery INTEGER NOT NULL DEFAULT 0;
ALTER TABLE devices ADD COLUMN polled_via TEXT NOT NULL DEFAULT 'snmp' CHECK (polled_via IN ('snmp', 'ssh'));
ALTER TABLE interfaces ADD COLUMN ipv6 TEXT NOT NULL DEFAULT '[]';
ALTER TABLE neighbors ADD COLUMN remote_ip_source TEXT NOT NULL DEFAULT '';

CREATE TABLE routing_peers (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  protocol TEXT NOT NULL CHECK (protocol IN ('bgp', 'ospf')),
  source TEXT NOT NULL CHECK (source IN ('snmp', 'ssh')),
  local_interface TEXT NOT NULL DEFAULT '',
  local_address TEXT NOT NULL DEFAULT '',
  remote_address TEXT NOT NULL DEFAULT '',
  remote_id TEXT NOT NULL DEFAULT '',
  remote_as INTEGER,
  state TEXT NOT NULL DEFAULT '',
  up INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX routing_peers_device ON routing_peers (device_id);
`,
  },
  {
    id: 3,
    name: "cloud networks, cloud credentials, cloud devices, declared links, interface VRFs",
    rebuild: true,
    sql: `
CREATE TABLE new_credentials (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  kind TEXT NOT NULL CHECK (kind IN ('snmp_v2c', 'snmp_v3', 'ssh', 'aws', 'azure', 'gcp')),
  description TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  snmp_level TEXT,
  auth_protocol TEXT,
  priv_protocol TEXT,
  snmp_context TEXT NOT NULL DEFAULT '',
  secret_enc TEXT,
  auth_key_enc TEXT,
  priv_key_enc TEXT,
  private_key_enc TEXT,
  passphrase_enc TEXT,
  cloud_role_arn TEXT NOT NULL DEFAULT '',
  external_id_enc TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO new_credentials (id, name, kind, description, username, snmp_level, auth_protocol, priv_protocol, snmp_context, secret_enc,
  auth_key_enc, priv_key_enc, private_key_enc, passphrase_enc, created_at, updated_at)
SELECT id, name, kind, description, username, snmp_level, auth_protocol, priv_protocol, snmp_context, secret_enc,
  auth_key_enc, priv_key_enc, private_key_enc, passphrase_enc, created_at, updated_at FROM credentials;
DROP TABLE credentials;
ALTER TABLE new_credentials RENAME TO credentials;

ALTER TABLE networks ADD COLUMN kind TEXT NOT NULL DEFAULT 'devices' CHECK (kind IN ('devices', 'aws', 'azure', 'gcp'));
ALTER TABLE networks ADD COLUMN cloud_credential_id INTEGER;
ALTER TABLE networks ADD COLUMN cloud_scope TEXT NOT NULL DEFAULT '';
ALTER TABLE networks ADD COLUMN include_instances INTEGER NOT NULL DEFAULT 0;

CREATE TABLE new_devices (
  id INTEGER PRIMARY KEY,
  network_id INTEGER REFERENCES networks (id) ON DELETE SET NULL,
  management_ip TEXT NOT NULL DEFAULT '',
  hostname TEXT NOT NULL DEFAULT '',
  sys_name TEXT NOT NULL DEFAULT '',
  sys_descr TEXT NOT NULL DEFAULT '',
  sys_object_id TEXT NOT NULL DEFAULT '',
  sys_object_name TEXT NOT NULL DEFAULT '',
  sys_location TEXT NOT NULL DEFAULT '',
  sys_contact TEXT NOT NULL DEFAULT '',
  uptime_seconds INTEGER,
  vendor TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  os_version TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  serial TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  site TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'up' CHECK (status IN ('up', 'unreachable')),
  snmp_credential_id INTEGER REFERENCES credentials (id) ON DELETE SET NULL,
  ssh_credential_id INTEGER REFERENCES credentials (id) ON DELETE SET NULL,
  snmp_version TEXT NOT NULL DEFAULT '',
  ssh_host_key TEXT NOT NULL DEFAULT '',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  last_polled_at TEXT NOT NULL,
  last_scan_run_id INTEGER,
  polled_via TEXT NOT NULL DEFAULT 'snmp' CHECK (polled_via IN ('snmp', 'ssh', 'aws', 'azure', 'gcp')),
  cloud_resource_id TEXT NOT NULL DEFAULT '',
  cloud_account TEXT NOT NULL DEFAULT '',
  cloud_region TEXT NOT NULL DEFAULT '',
  cloud_details TEXT NOT NULL DEFAULT '{}'
);
INSERT INTO new_devices (id, network_id, management_ip, hostname, sys_name, sys_descr, sys_object_id, sys_object_name, sys_location, sys_contact,
  uptime_seconds, vendor, platform, os_version, model, serial, role, site, status, snmp_credential_id, ssh_credential_id, snmp_version,
  ssh_host_key, first_seen_at, last_seen_at, last_polled_at, last_scan_run_id, polled_via)
SELECT id, network_id, management_ip, hostname, sys_name, sys_descr, sys_object_id, sys_object_name, sys_location, sys_contact,
  uptime_seconds, vendor, platform, os_version, model, serial, role, site, status, snmp_credential_id, ssh_credential_id, snmp_version,
  ssh_host_key, first_seen_at, last_seen_at, last_polled_at, last_scan_run_id, polled_via FROM devices;
DROP TABLE devices;
ALTER TABLE new_devices RENAME TO devices;
CREATE INDEX devices_network ON devices (network_id);
CREATE INDEX devices_sys_name ON devices (sys_name COLLATE NOCASE);
-- A polled device owns its management address. Cloud resources may share one, or have none.
CREATE UNIQUE INDEX devices_management_ip ON devices (management_ip) WHERE polled_via IN ('snmp', 'ssh');
CREATE UNIQUE INDEX devices_cloud_resource ON devices (cloud_resource_id) WHERE cloud_resource_id <> '';

ALTER TABLE interfaces ADD COLUMN vrf TEXT NOT NULL DEFAULT '';

-- Links a cloud provider states outright (an attachment, a peering, a tunnel), stored on one end.
CREATE TABLE declared_links (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  local_interface TEXT NOT NULL DEFAULT '',
  remote_resource_id TEXT NOT NULL DEFAULT '',
  remote_interface TEXT NOT NULL DEFAULT '',
  remote_name TEXT NOT NULL DEFAULT '',
  remote_platform TEXT NOT NULL DEFAULT '',
  remote_role TEXT NOT NULL DEFAULT '',
  remote_ip TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT ''
);
CREATE INDEX declared_links_device ON declared_links (device_id);
`,
  },
  {
    id: 4,
    name: "Azure tenant on cloud credentials",
    sql: `
-- Azure: the directory (tenant) a service principal signs in to. Not a secret.
ALTER TABLE credentials ADD COLUMN cloud_tenant TEXT NOT NULL DEFAULT '';
`,
  },
  {
    id: 5,
    name: "Cloud routers' BGP sessions as routing peers",
    rebuild: true,
    sql: `
-- A GCP Cloud Router's BGP peers are stored as routing peers, read from the provider's API.
CREATE TABLE routing_peers_new (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  protocol TEXT NOT NULL CHECK (protocol IN ('bgp', 'ospf')),
  source TEXT NOT NULL CHECK (source IN ('snmp', 'ssh', 'aws', 'azure', 'gcp')),
  local_interface TEXT NOT NULL DEFAULT '',
  local_address TEXT NOT NULL DEFAULT '',
  remote_address TEXT NOT NULL DEFAULT '',
  remote_id TEXT NOT NULL DEFAULT '',
  remote_as INTEGER,
  state TEXT NOT NULL DEFAULT '',
  up INTEGER NOT NULL DEFAULT 0
);
INSERT INTO routing_peers_new SELECT id, device_id, protocol, source, local_interface, local_address, remote_address, remote_id, remote_as, state, up FROM routing_peers;
DROP TABLE routing_peers;
ALTER TABLE routing_peers_new RENAME TO routing_peers;
CREATE INDEX routing_peers_device ON routing_peers (device_id);
`,
  },
  {
    id: 6,
    name: "The cloud side's AS on cloud BGP sessions",
    sql: `
-- The AS of the cloud side of a BGP session (an AWS, Azure, or GCP gateway or router), so a
-- polled router's BGP peer can be matched to it (hybrid links). NULL for a polled device's peers.
ALTER TABLE routing_peers ADD COLUMN local_as INTEGER;
`,
  },
  {
    id: 7,
    name: "Port-channel membership on interfaces",
    sql: `
-- The name of the port-channel (LAG) an interface is a member of, or '' for none.
ALTER TABLE interfaces ADD COLUMN member_of TEXT NOT NULL DEFAULT '';
`,
  },
  {
    id: 8,
    name: "VRFs on routing peers",
    sql: `
-- The VRF (routing instance) a polled device's OSPF or BGP peer is in, or '' for the default table.
ALTER TABLE routing_peers ADD COLUMN vrf TEXT NOT NULL DEFAULT '';
`,
  },
  {
    id: 9,
    name: "VLANs",
    sql: `
-- The VLANs a polled switch has, with their names.
CREATE TABLE vlans (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  vlan_id INTEGER NOT NULL CHECK (vlan_id BETWEEN 1 AND 4094),
  name TEXT NOT NULL DEFAULT '',
  UNIQUE (device_id, vlan_id)
);
-- Each switch port's VLANs: 'access' with access_vlan, or 'trunk' with native_vlan and
-- trunk_vlans (a list such as 10,20,30-32; NULL is every VLAN). '' is a routed port or unknown.
ALTER TABLE interfaces ADD COLUMN switchport_mode TEXT NOT NULL DEFAULT '' CHECK (switchport_mode IN ('', 'access', 'trunk'));
ALTER TABLE interfaces ADD COLUMN access_vlan INTEGER;
ALTER TABLE interfaces ADD COLUMN native_vlan INTEGER;
ALTER TABLE interfaces ADD COLUMN trunk_vlans TEXT;
`,
  },
  {
    id: 10,
    name: "Routing peers' local router ID",
    sql: `
-- The device's own BGP identifier or OSPF router ID for the session, '' when the source does not say.
-- It pairs two routers whose OSPFv3 or BGP session runs over link-local addresses.
ALTER TABLE routing_peers ADD COLUMN local_id TEXT NOT NULL DEFAULT '';
`,
  },
  {
    id: 11,
    name: "Reachable devices with no management access",
    rebuild: true,
    sql: `
-- status 'reachable': the device answers TCP on a management port (22, 443, 830) but neither SNMP nor SSH.
-- tcp_answer keeps what answered, such as '22 open, 443 refused'.
CREATE TABLE new_devices (
  id INTEGER PRIMARY KEY,
  network_id INTEGER REFERENCES networks (id) ON DELETE SET NULL,
  management_ip TEXT NOT NULL DEFAULT '',
  hostname TEXT NOT NULL DEFAULT '',
  sys_name TEXT NOT NULL DEFAULT '',
  sys_descr TEXT NOT NULL DEFAULT '',
  sys_object_id TEXT NOT NULL DEFAULT '',
  sys_object_name TEXT NOT NULL DEFAULT '',
  sys_location TEXT NOT NULL DEFAULT '',
  sys_contact TEXT NOT NULL DEFAULT '',
  uptime_seconds INTEGER,
  vendor TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  os_version TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  serial TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  site TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'up' CHECK (status IN ('up', 'reachable', 'unreachable')),
  snmp_credential_id INTEGER REFERENCES credentials (id) ON DELETE SET NULL,
  ssh_credential_id INTEGER REFERENCES credentials (id) ON DELETE SET NULL,
  snmp_version TEXT NOT NULL DEFAULT '',
  ssh_host_key TEXT NOT NULL DEFAULT '',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  last_polled_at TEXT NOT NULL,
  last_scan_run_id INTEGER,
  polled_via TEXT NOT NULL DEFAULT 'snmp' CHECK (polled_via IN ('snmp', 'ssh', 'aws', 'azure', 'gcp')),
  cloud_resource_id TEXT NOT NULL DEFAULT '',
  cloud_account TEXT NOT NULL DEFAULT '',
  cloud_region TEXT NOT NULL DEFAULT '',
  cloud_details TEXT NOT NULL DEFAULT '{}',
  tcp_answer TEXT NOT NULL DEFAULT ''
);
INSERT INTO new_devices (id, network_id, management_ip, hostname, sys_name, sys_descr, sys_object_id, sys_object_name, sys_location, sys_contact,
  uptime_seconds, vendor, platform, os_version, model, serial, role, site, status, snmp_credential_id, ssh_credential_id, snmp_version,
  ssh_host_key, first_seen_at, last_seen_at, last_polled_at, last_scan_run_id, polled_via, cloud_resource_id, cloud_account, cloud_region,
  cloud_details)
SELECT id, network_id, management_ip, hostname, sys_name, sys_descr, sys_object_id, sys_object_name, sys_location, sys_contact,
  uptime_seconds, vendor, platform, os_version, model, serial, role, site, status, snmp_credential_id, ssh_credential_id, snmp_version,
  ssh_host_key, first_seen_at, last_seen_at, last_polled_at, last_scan_run_id, polled_via, cloud_resource_id, cloud_account, cloud_region,
  cloud_details FROM devices;
DROP TABLE devices;
ALTER TABLE new_devices RENAME TO devices;
CREATE INDEX devices_network ON devices (network_id);
CREATE INDEX devices_sys_name ON devices (sys_name COLLATE NOCASE);
CREATE UNIQUE INDEX devices_management_ip ON devices (management_ip) WHERE polled_via IN ('snmp', 'ssh');
CREATE UNIQUE INDEX devices_cloud_resource ON devices (cloud_resource_id) WHERE cloud_resource_id <> '';
`,
  },
  {
    id: 12,
    name: "Endpoints at the edge",
    sql: `
-- collect_endpoints: read the forwarding table of the network's switches (#34). Off by default.
ALTER TABLE networks ADD COLUMN collect_endpoints INTEGER NOT NULL DEFAULT 0;
-- A MAC address learned on a switch's access port, with the addresses ARP gives it (comma-separated, at most four).
CREATE TABLE endpoints (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  interface TEXT NOT NULL,
  vlan INTEGER NOT NULL DEFAULT 0,
  mac TEXT NOT NULL,
  ips TEXT NOT NULL DEFAULT '',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  UNIQUE (device_id, mac, vlan)
);
CREATE INDEX endpoints_mac ON endpoints (mac);
CREATE INDEX endpoints_last_seen ON endpoints (last_seen_at);
`,
  },
  {
    id: 13,
    name: "Change history",
    sql: `
-- One row per difference a scan found (#36). device_name keeps the name when the device is deleted.
-- run_id has no foreign key: scan runs are pruned sooner than changes.
CREATE TABLE change_events (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  network_id INTEGER REFERENCES networks (id) ON DELETE SET NULL,
  run_id INTEGER,
  device_id INTEGER REFERENCES devices (id) ON DELETE SET NULL,
  other_device_id INTEGER REFERENCES devices (id) ON DELETE SET NULL,
  device_name TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  before TEXT NOT NULL DEFAULT '',
  after TEXT NOT NULL DEFAULT ''
);
CREATE INDEX change_events_at ON change_events (at);
CREATE INDEX change_events_device ON change_events (device_id, at);
CREATE INDEX change_events_other_device ON change_events (other_device_id, at);
CREATE INDEX change_events_network ON change_events (network_id, at);
CREATE INDEX change_events_run ON change_events (run_id);
`,
  },
  {
    id: 14,
    name: "Change summary on scan runs",
    sql: `
-- How many changes a scan found, and the summary line (#38). NULL: the run is older than change history.
ALTER TABLE scan_runs ADD COLUMN change_count INTEGER;
ALTER TABLE scan_runs ADD COLUMN change_summary TEXT NOT NULL DEFAULT '';
`,
  },
  {
    id: 15,
    name: "Stale devices",
    sql: `
-- Per network (#40): days without an answer before a device is stale, and before it is removed. 0: off.
ALTER TABLE networks ADD COLUMN stale_after_days INTEGER NOT NULL DEFAULT 0;
ALTER TABLE networks ADD COLUMN remove_after_days INTEGER NOT NULL DEFAULT 0;
-- omit_stale: leave stale devices out of what consumers receive.
ALTER TABLE networks ADD COLUMN omit_stale INTEGER NOT NULL DEFAULT 0;
-- When a device went stale. NULL: it is not stale. A poll that reaches it clears it.
ALTER TABLE devices ADD COLUMN stale_since TEXT;
`,
  },
  {
    id: 16,
    name: "Webhooks",
    sql: `
-- Webhook endpoints (#42). The URL and the signing secret are SecretBox values: a chat
-- service's webhook URL is itself a credential. url_origin (scheme, host, port) is for display.
CREATE TABLE webhooks (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  url_enc TEXT,
  url_origin TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL DEFAULT 'json',
  events TEXT NOT NULL DEFAULT '[]',
  secret_enc TEXT,
  allow_http INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_delivery_at TEXT,
  last_delivery_status TEXT NOT NULL DEFAULT '',
  last_delivery_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX webhooks_name ON webhooks (name COLLATE NOCASE);
-- One row per delivery: what was sent (event texts, device names and addresses; never a
-- credential) and how it went. status: pending, retrying, delivered, failed.
CREATE TABLE webhook_deliveries (
  id INTEGER PRIMARY KEY,
  webhook_id INTEGER NOT NULL REFERENCES webhooks (id) ON DELETE CASCADE,
  events TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  response_code INTEGER,
  error TEXT NOT NULL DEFAULT '',
  next_attempt_at TEXT,
  created_at TEXT NOT NULL,
  delivered_at TEXT
);
CREATE INDEX webhook_deliveries_webhook ON webhook_deliveries (webhook_id, id);
CREATE INDEX webhook_deliveries_due ON webhook_deliveries (status, next_attempt_at);
CREATE INDEX webhook_deliveries_created ON webhook_deliveries (created_at);
`,
  },
  {
    id: 17,
    name: "API tokens",
    sql: `
-- Bearer tokens for scripts (#44). Only a SHA-256 hash of the token is kept, never
-- the token. prefix is its first characters, to tell tokens apart. role: viewer,
-- scan, or admin. A token dies with the user who created it.
CREATE TABLE api_tokens (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  prefix TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('viewer', 'scan', 'admin')),
  created_by INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_used_at TEXT,
  last_used_ip TEXT NOT NULL DEFAULT '',
  use_count INTEGER NOT NULL DEFAULT 0
);
`,
  },
  {
    id: 18,
    name: "Key check and server presence",
    sql: `
-- Key rotation (#46). key_material holds SecretBox values that belong to the key
-- itself: 'check', a known value that shows whether the current key is the one
-- the database was saved with, and 'mac', the key recovery codes are hashed
-- under, kept once the encryption key has been rotated.
CREATE TABLE key_material (
  name TEXT PRIMARY KEY,
  value_enc TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- One row while a server runs, refreshed every 30 seconds and removed at a
-- clean shutdown, so the rotate-key command can refuse to run beside it.
CREATE TABLE server_presence (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  pid INTEGER NOT NULL,
  host TEXT NOT NULL,
  started_at TEXT NOT NULL,
  seen_at TEXT NOT NULL
);
`,
  },
  {
    id: 19,
    name: "Combined diagram on NerdGram connections",
    sql: `
-- A combined diagram of several networks (#54): its name, '' for none, and the networks' ids as a JSON array.
ALTER TABLE consumers ADD COLUMN combined_name TEXT NOT NULL DEFAULT '';
ALTER TABLE consumers ADD COLUMN combined_network_ids TEXT NOT NULL DEFAULT '[]';
`,
  },
  {
    id: 20,
    name: "HTTP feeds",
    sql: `
-- HTTP feeds (#73): after a scan, NerdPoll posts the network's topology document (#72) to an
-- address an administrator set up. The address and the signing secret are SecretBox values,
-- as for webhooks; url_origin (scheme, host, port) is for display. all_networks: every network,
-- including ones added later; otherwise network_ids, a JSON array.
CREATE TABLE feeds (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  url_enc TEXT,
  url_origin TEXT NOT NULL DEFAULT '',
  secret_enc TEXT,
  all_networks INTEGER NOT NULL DEFAULT 1,
  network_ids TEXT NOT NULL DEFAULT '[]',
  allow_http INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  send_after_scans INTEGER NOT NULL DEFAULT 1,
  omit_stale INTEGER NOT NULL DEFAULT 0,
  last_delivery_at TEXT,
  last_delivery_status TEXT NOT NULL DEFAULT '',
  last_delivery_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX feeds_name ON feeds (name COLLATE NOCASE);
-- One row per delivery of one network's topology, or a test. The body is not kept: each attempt
-- sends the network as it is then. kind: scan, manual (Send now), or test. status: pending,
-- retrying, delivered, failed, or replaced (a newer delivery of the same network took its place).
-- network_id is not a reference: a delivery outlives its network, and says so.
CREATE TABLE feed_deliveries (
  id INTEGER PRIMARY KEY,
  feed_id INTEGER NOT NULL REFERENCES feeds (id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  network_id INTEGER,
  network_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  response_code INTEGER,
  error TEXT NOT NULL DEFAULT '',
  devices INTEGER,
  bytes INTEGER,
  gzipped INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  created_at TEXT NOT NULL,
  delivered_at TEXT,
  finished_at TEXT
);
CREATE INDEX feed_deliveries_feed ON feed_deliveries (feed_id, id);
CREATE INDEX feed_deliveries_due ON feed_deliveries (status, next_attempt_at);
CREATE INDEX feed_deliveries_created ON feed_deliveries (created_at);
`,
  },
  {
    id: 21,
    name: "NetBox outputs",
    sql: `
-- NetBox outputs (#75): NerdPoll creates and updates NetBox objects through NetBox's REST API.
-- The API token is a SecretBox value; base_url is the NetBox address, which holds no secret.
-- all_networks: every network, including ones added later; otherwise network_ids, a JSON array.
-- delete_removed: delete a NetBox device NerdPoll created once a network's Remove after removed
-- the device in NerdPoll. Off by default. last_sync_counts: what the last sync did, a JSON object.
CREATE TABLE netbox_connections (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  token_enc TEXT,
  allow_http INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  sync_after_scans INTEGER NOT NULL DEFAULT 1,
  all_networks INTEGER NOT NULL DEFAULT 1,
  network_ids TEXT NOT NULL DEFAULT '[]',
  delete_removed INTEGER NOT NULL DEFAULT 0,
  netbox_version TEXT NOT NULL DEFAULT '',
  last_sync_at TEXT,
  last_sync_status TEXT NOT NULL DEFAULT '',
  last_sync_message TEXT NOT NULL DEFAULT '',
  last_sync_counts TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX netbox_connections_name ON netbox_connections (name COLLATE NOCASE);
-- Devices a network's Remove after timer removed (#40), so a NetBox output can tell them from
-- devices removed any other way. device_id is not a reference: the device is gone.
CREATE TABLE aged_out_devices (
  device_id INTEGER PRIMARY KEY,
  network_id INTEGER,
  name TEXT NOT NULL DEFAULT '',
  removed_at TEXT NOT NULL
);
CREATE INDEX aged_out_devices_removed ON aged_out_devices (removed_at);
-- A device id is never used twice. devices.id is a plain INTEGER PRIMARY KEY, so SQLite would give
-- the next device the id of the newest one deleted; an app that keeps device ids, such as a NetBox
-- output's custom field, would then take one device for another. The trigger keeps the highest id
-- ever deleted, and DeviceStore gives each new device an id above it.
CREATE TABLE id_high_water (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
INSERT INTO id_high_water (name, value) VALUES ('devices', COALESCE((SELECT MAX(id) FROM devices), 0));
CREATE TRIGGER devices_id_high_water AFTER DELETE ON devices
BEGIN
  INSERT INTO id_high_water (name, value) VALUES ('devices', OLD.id)
    ON CONFLICT (name) DO UPDATE SET value = MAX(value, excluded.value);
END;
`,
  },
  {
    id: 22,
    name: "Crypto inventory",
    sql: `
-- Crypto inventory (#88): an opt-in scan, per network, of the TLS a network's addresses offer.
-- crypto_allowed: an administrator confirmed the scan is authorized; who and when are kept.
ALTER TABLE networks ADD COLUMN crypto_allowed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE networks ADD COLUMN crypto_authorized_by TEXT NOT NULL DEFAULT '';
ALTER TABLE networks ADD COLUMN crypto_authorized_at TEXT;
-- One row per crypto scan. scope: all (the network's targets and its devices) or devices.
CREATE TABLE crypto_scans (
  id INTEGER PRIMARY KEY,
  network_id INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'all',
  trigger TEXT NOT NULL DEFAULT 'manual',
  requested_by TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued',
  hosts_total INTEGER NOT NULL DEFAULT 0,
  hosts_done INTEGER NOT NULL DEFAULT 0,
  ports_per_host INTEGER NOT NULL DEFAULT 0,
  connections INTEGER NOT NULL DEFAULT 0,
  open_ports INTEGER NOT NULL DEFAULT 0,
  tls_endpoints INTEGER NOT NULL DEFAULT 0,
  certificates INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  log TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX crypto_scans_network ON crypto_scans (network_id, id);
-- An open port at an address, as the newest scan of it found it. The JSON columns are arrays:
-- tls_versions of names, suites of {version, name, standardName}, groups of {name, postQuantum, bits},
-- alpn of names; negotiated is {version, suite, group}, what a modern client gets.
CREATE TABLE crypto_endpoints (
  id INTEGER PRIMARY KEY,
  network_id INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
  address TEXT NOT NULL,
  port INTEGER NOT NULL,
  service TEXT NOT NULL DEFAULT '',
  servername TEXT NOT NULL DEFAULT '',
  tls INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  tls_versions TEXT NOT NULL DEFAULT '[]',
  suites TEXT NOT NULL DEFAULT '[]',
  groups TEXT NOT NULL DEFAULT '[]',
  alpn TEXT NOT NULL DEFAULT '[]',
  negotiated TEXT NOT NULL DEFAULT '{}',
  trusted INTEGER NOT NULL DEFAULT 0,
  trust_error TEXT NOT NULL DEFAULT '',
  name_matches INTEGER NOT NULL DEFAULT 0,
  handshakes INTEGER NOT NULL DEFAULT 0,
  incomplete INTEGER NOT NULL DEFAULT 0,
  last_scan_id INTEGER,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
CREATE UNIQUE INDEX crypto_endpoints_place ON crypto_endpoints (network_id, address, port);
CREATE INDEX crypto_endpoints_address ON crypto_endpoints (address);
-- Certificates, once each by SHA-256 fingerprint. der is the certificate itself, which is public.
CREATE TABLE crypto_certificates (
  id INTEGER PRIMARY KEY,
  fingerprint TEXT NOT NULL UNIQUE,
  subject TEXT NOT NULL DEFAULT '',
  subject_cn TEXT NOT NULL DEFAULT '',
  sans TEXT NOT NULL DEFAULT '[]',
  issuer TEXT NOT NULL DEFAULT '',
  issuer_cn TEXT NOT NULL DEFAULT '',
  serial TEXT NOT NULL DEFAULT '',
  not_before TEXT NOT NULL,
  not_after TEXT NOT NULL,
  key_type TEXT NOT NULL DEFAULT '',
  key_bits INTEGER,
  key_curve TEXT NOT NULL DEFAULT '',
  signature_algorithm TEXT NOT NULL DEFAULT '',
  self_signed INTEGER NOT NULL DEFAULT 0,
  is_ca INTEGER NOT NULL DEFAULT 0,
  der TEXT NOT NULL DEFAULT '',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
CREATE INDEX crypto_certificates_not_after ON crypto_certificates (not_after);
-- The chain an endpoint sent, the server's own certificate at position 0.
CREATE TABLE crypto_endpoint_certificates (
  endpoint_id INTEGER NOT NULL REFERENCES crypto_endpoints (id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  certificate_id INTEGER NOT NULL REFERENCES crypto_certificates (id) ON DELETE CASCADE,
  PRIMARY KEY (endpoint_id, position)
);
CREATE INDEX crypto_endpoint_certificates_certificate ON crypto_endpoint_certificates (certificate_id);
`,
  },
  {
    id: 23,
    name: "Crypto inventory: SSH",
    sql: `
-- SSH in the crypto inventory (#89): what an SSH server's KEXINIT offers, and its host keys.
-- ssh_algorithms is {kex, hostKey, ciphers, macs, compression}, each an array of names in the server's order;
-- ssh_legacy the names among them that are past their time; ssh_host_key_notes [{family, detail}], the host key
-- types offered whose key could not be read.
ALTER TABLE crypto_endpoints ADD COLUMN ssh INTEGER NOT NULL DEFAULT 0;
ALTER TABLE crypto_endpoints ADD COLUMN ssh_banner TEXT NOT NULL DEFAULT '';
ALTER TABLE crypto_endpoints ADD COLUMN ssh_algorithms TEXT NOT NULL DEFAULT '{}';
ALTER TABLE crypto_endpoints ADD COLUMN ssh_legacy TEXT NOT NULL DEFAULT '[]';
ALTER TABLE crypto_endpoints ADD COLUMN ssh_post_quantum INTEGER NOT NULL DEFAULT 0;
ALTER TABLE crypto_endpoints ADD COLUMN ssh_host_key_notes TEXT NOT NULL DEFAULT '[]';
ALTER TABLE crypto_scans ADD COLUMN ssh_endpoints INTEGER NOT NULL DEFAULT 0;
-- SSH host keys, once each by SHA-256 fingerprint. Public keys only: a server never sends its private key.
CREATE TABLE crypto_host_keys (
  id INTEGER PRIMARY KEY,
  fingerprint TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL DEFAULT '',
  bits INTEGER,
  curve TEXT NOT NULL DEFAULT '',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
CREATE TABLE crypto_endpoint_host_keys (
  endpoint_id INTEGER NOT NULL REFERENCES crypto_endpoints (id) ON DELETE CASCADE,
  host_key_id INTEGER NOT NULL REFERENCES crypto_host_keys (id) ON DELETE CASCADE,
  algorithm TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (endpoint_id, host_key_id)
);
CREATE INDEX crypto_endpoint_host_keys_key ON crypto_endpoint_host_keys (host_key_id);
`,
  },
  {
    id: 24,
    name: "Crypto inventory: STARTTLS",
    sql: `
-- STARTTLS in the crypto inventory (#90): on a port where a service upgrades a plain-text connection,
-- the protocol NerdPoll spoke (smtp, imap, pop3, ftp, xmpp, ldap, postgres) and what the upgrade did:
-- upgraded, notOffered, or refused, with the server's reason. Empty on every other port.
ALTER TABLE crypto_endpoints ADD COLUMN starttls TEXT NOT NULL DEFAULT '';
ALTER TABLE crypto_endpoints ADD COLUMN starttls_status TEXT NOT NULL DEFAULT '';
ALTER TABLE crypto_endpoints ADD COLUMN starttls_detail TEXT NOT NULL DEFAULT '';
ALTER TABLE crypto_endpoints ADD COLUMN starttls_sent TEXT NOT NULL DEFAULT '[]';
ALTER TABLE crypto_scans ADD COLUMN starttls_endpoints INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    id: 25,
    name: "Crypto inventory: certificate expiry warnings",
    sql: `
-- The crypto.certificate_expiring webhook event (#91): which certificates each network has been told about,
-- so each is told once when it comes within the expiry warning (stage expiring) and once when it has expired
-- (stage expired). not_after is the certificate's, as it was when told.
CREATE TABLE crypto_certificate_warnings (
  certificate_id INTEGER NOT NULL REFERENCES crypto_certificates (id) ON DELETE CASCADE,
  network_id INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK (stage IN ('expiring', 'expired')),
  not_after TEXT NOT NULL,
  warned_at TEXT NOT NULL,
  PRIMARY KEY (certificate_id, network_id)
);
CREATE INDEX crypto_certificate_warnings_network ON crypto_certificate_warnings (network_id);
`,
  },
  {
    id: 26,
    name: "Crypto inventory: port tiers and schedules",
    sql: `
-- Wider port coverage and scheduled crypto scans (#92).
-- crypto_port_tier: default, extended, custom (the default ports and crypto_custom_ports), or all (1 to 65535).
-- crypto_schedule_*: a crypto scan on its own schedule, off by default; scope devices or all.
ALTER TABLE networks ADD COLUMN crypto_port_tier TEXT NOT NULL DEFAULT 'default';
ALTER TABLE networks ADD COLUMN crypto_custom_ports TEXT NOT NULL DEFAULT '';
ALTER TABLE networks ADD COLUMN crypto_schedule_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE networks ADD COLUMN crypto_schedule_minutes INTEGER NOT NULL DEFAULT 10080;
ALTER TABLE networks ADD COLUMN crypto_schedule_scope TEXT NOT NULL DEFAULT 'devices';
ALTER TABLE networks ADD COLUMN crypto_next_run_at TEXT;
ALTER TABLE networks ADD COLUMN crypto_last_run_at TEXT;
-- What each crypto scan tried, and what changed since the scan before it: endpoints new and gone, and
-- endpoints whose certificate changed.
ALTER TABLE crypto_scans ADD COLUMN port_tier TEXT NOT NULL DEFAULT 'default';
ALTER TABLE crypto_scans ADD COLUMN endpoints_new INTEGER NOT NULL DEFAULT 0;
ALTER TABLE crypto_scans ADD COLUMN endpoints_gone INTEGER NOT NULL DEFAULT 0;
ALTER TABLE crypto_scans ADD COLUMN certificates_changed INTEGER NOT NULL DEFAULT 0;
-- compared: 1 when an earlier scan of the network had finished, so the counts above mean something.
ALTER TABLE crypto_scans ADD COLUMN compared INTEGER NOT NULL DEFAULT 0;
-- The changes themselves, the first 500 of a scan. kind: new, gone, or certificate.
CREATE TABLE crypto_scan_changes (
  id INTEGER PRIMARY KEY,
  scan_id INTEGER NOT NULL REFERENCES crypto_scans (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('new', 'gone', 'certificate')),
  address TEXT NOT NULL,
  port INTEGER NOT NULL,
  service TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX crypto_scan_changes_scan ON crypto_scan_changes (scan_id, id);
`,
  },
  {
    id: 27,
    name: "Crypto inventory: IKE and DTLS over UDP",
    sql: `
-- UDP in crypto scans (#93): IKE on VPN gateways, and DTLS. crypto_udp: a network's crypto scans also try
-- the UDP ports, off by default.
ALTER TABLE networks ADD COLUMN crypto_udp INTEGER NOT NULL DEFAULT 0;
-- transport: tcp or udp, so TCP 500 and UDP 500 are two endpoints. ike: what an IKE port answered, as JSON
-- (versions, the proposal chosen, each transform taken, IKEv1); empty on every other endpoint.
ALTER TABLE crypto_endpoints ADD COLUMN transport TEXT NOT NULL DEFAULT 'tcp' CHECK (transport IN ('tcp', 'udp'));
ALTER TABLE crypto_endpoints ADD COLUMN ike TEXT NOT NULL DEFAULT '';
DROP INDEX crypto_endpoints_place;
CREATE UNIQUE INDEX crypto_endpoints_place ON crypto_endpoints (network_id, address, transport, port);
ALTER TABLE crypto_scan_changes ADD COLUMN transport TEXT NOT NULL DEFAULT 'tcp';
-- What a scan tried over UDP, and found: UDP ports each address, datagrams sent, IKE and DTLS endpoints.
ALTER TABLE crypto_scans ADD COLUMN udp_ports INTEGER NOT NULL DEFAULT 0;
ALTER TABLE crypto_scans ADD COLUMN datagrams INTEGER NOT NULL DEFAULT 0;
ALTER TABLE crypto_scans ADD COLUMN ike_endpoints INTEGER NOT NULL DEFAULT 0;
ALTER TABLE crypto_scans ADD COLUMN dtls_endpoints INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    id: 28,
    name: "Scan logs line by line",
    sql: `
-- A scan's log, one row a line (#109), for discovery and crypto scans: up to 50,000 lines a scan, its first
-- 45,000 and its newest 5,000. n numbers a scan's lines from 1; problem: 1 for a line that reports a
-- failure, a timeout, or something not read. Scans from before keep their log in the old text column.
CREATE TABLE scan_log_lines (
  run_id INTEGER NOT NULL REFERENCES scan_runs (id) ON DELETE CASCADE,
  n INTEGER NOT NULL,
  at TEXT NOT NULL,
  text TEXT NOT NULL,
  problem INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (run_id, n)
) WITHOUT ROWID;
CREATE TABLE crypto_scan_log_lines (
  scan_id INTEGER NOT NULL REFERENCES crypto_scans (id) ON DELETE CASCADE,
  n INTEGER NOT NULL,
  at TEXT NOT NULL,
  text TEXT NOT NULL,
  problem INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (scan_id, n)
) WITHOUT ROWID;
-- Lines between a scan's first 45,000 and its newest 5,000: counted, not kept.
ALTER TABLE scan_runs ADD COLUMN log_lines_dropped INTEGER NOT NULL DEFAULT 0;
ALTER TABLE crypto_scans ADD COLUMN log_lines_dropped INTEGER NOT NULL DEFAULT 0;
-- Matching a device by serial number reads every device without it (#108).
CREATE INDEX devices_serial ON devices (serial);
`,
  },
  {
    id: 29,
    name: "Scans resume after a restart",
    sql: `
-- A scan left running when NerdPoll stops resumes when it starts again (#110). resume_state: what the scan
-- began from (the network as it was, for change history, and a fingerprint of its targets), written once;
-- checkpoint: how far it has gone, written as it runs. Both are cleared when the scan finishes.
ALTER TABLE scan_runs ADD COLUMN resume_state TEXT NOT NULL DEFAULT '';
ALTER TABLE scan_runs ADD COLUMN checkpoint TEXT NOT NULL DEFAULT '';
ALTER TABLE scan_runs ADD COLUMN resumes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE crypto_scans ADD COLUMN checkpoint TEXT NOT NULL DEFAULT '';
ALTER TABLE crypto_scans ADD COLUMN resumes INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    id: 30,
    name: "NerdGram connections choose their networks and layout",
    sql: `
-- A NerdGram connection sends every network (all_networks), or the ones in network_ids, a JSON array (#117).
-- group_by, direction, and include_down are sent with each diagram: '' groups nothing.
-- allow_http: an http:// address needs it. A connection that already uses one keeps working.
ALTER TABLE consumers ADD COLUMN all_networks INTEGER NOT NULL DEFAULT 1;
ALTER TABLE consumers ADD COLUMN network_ids TEXT NOT NULL DEFAULT '[]';
ALTER TABLE consumers ADD COLUMN group_by TEXT NOT NULL DEFAULT '';
ALTER TABLE consumers ADD COLUMN direction TEXT NOT NULL DEFAULT 'LR';
ALTER TABLE consumers ADD COLUMN include_down INTEGER NOT NULL DEFAULT 0;
ALTER TABLE consumers ADD COLUMN allow_http INTEGER NOT NULL DEFAULT 0;
UPDATE consumers SET allow_http = 1 WHERE base_url LIKE 'http:%';
`,
  },
  {
    id: 31,
    name: "Diagrams sent to NerdGram are recorded",
    sql: `
-- One row per diagram a NerdGram connection sends: a network's own (network_id), or its combined diagram (network_id NULL) (#118).
-- path is where NerdGram holds it, so a renamed network or folder renames the diagram there at the next sync.
-- sent_at is when NerdGram last took it; status is ok, failed, or skipped, for the last attempt.
CREATE TABLE nerdgram_diagrams (
  id INTEGER PRIMARY KEY,
  consumer_id INTEGER NOT NULL REFERENCES consumers (id) ON DELETE CASCADE,
  network_id INTEGER REFERENCES networks (id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  devices INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  sent_at TEXT,
  attempted_at TEXT NOT NULL
);
CREATE UNIQUE INDEX nerdgram_diagrams_one ON nerdgram_diagrams (consumer_id, IFNULL(network_id, 0));
CREATE INDEX nerdgram_diagrams_network ON nerdgram_diagrams (network_id);
`,
  },
  {
    id: 32,
    name: "NerdGram baselines named after each sync",
    sql: `
-- After a sync that changed a diagram, NerdPoll names the revision it wrote as a NerdGram baseline (#126).
-- baseline_keep: how many of its own baselines a connection keeps per diagram; 0 names none.
-- mermaid_hash: a SHA-256 of the Mermaid text NerdGram last answered, to tell whether a sync changed the diagram.
ALTER TABLE consumers ADD COLUMN baseline_keep INTEGER NOT NULL DEFAULT 30;
ALTER TABLE nerdgram_diagrams ADD COLUMN mermaid_hash TEXT;
-- Each baseline NerdPoll named: revision_id is NerdGram's, scan_id the scan whose sync named it (NULL for Sync now).
CREATE TABLE nerdgram_baselines (
  id INTEGER PRIMARY KEY,
  diagram_id INTEGER NOT NULL REFERENCES nerdgram_diagrams (id) ON DELETE CASCADE,
  revision_id TEXT NOT NULL,
  name TEXT NOT NULL,
  scan_id INTEGER REFERENCES scan_runs (id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX nerdgram_baselines_diagram ON nerdgram_baselines (diagram_id, id);
CREATE INDEX nerdgram_baselines_scan ON nerdgram_baselines (scan_id);
`,
  },
  {
    id: 33,
    name: "NerdPoll facts as tags on NerdGram diagrams",
    sql: `
-- After each sync NerdPoll sets nerdpoll: tags on the devices of each diagram (#127).
-- tag_facts: the facts a connection tags, comma separated, from role, vendor, stale, crypto, changed; empty tags none.
ALTER TABLE consumers ADD COLUMN tag_facts TEXT NOT NULL DEFAULT 'role,vendor,stale,crypto,changed';
-- tagged: the diagram has, or may have, nerdpoll: tags, so turning facts off still takes them away.
ALTER TABLE nerdgram_diagrams ADD COLUMN tagged INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    id: 34,
    name: "NerdGram's checks of each diagram",
    sql: `
-- After each sync NerdPoll asks NerdGram to check (lint) the diagram it wrote (#128).
-- lint_errors and lint_warnings: NULL until it has been checked once; lint_messages: the first problems, as JSON.
ALTER TABLE nerdgram_diagrams ADD COLUMN lint_errors INTEGER;
ALTER TABLE nerdgram_diagrams ADD COLUMN lint_warnings INTEGER;
ALTER TABLE nerdgram_diagrams ADD COLUMN lint_messages TEXT NOT NULL DEFAULT '[]';
ALTER TABLE nerdgram_diagrams ADD COLUMN linted_at TEXT;
`,
  },
  {
    id: 35,
    name: "Cable maps checked against neighbors",
    sql: `
-- After each sync NerdPoll asks NerdGram to compare the cable maps a diagram links with the
-- diagram's CDP and LLDP neighbors (#129). cable_check: on or off; cable_maps: the maps to use,
-- as a JSON array of paths, for a diagram that links none.
ALTER TABLE consumers ADD COLUMN cable_check INTEGER NOT NULL DEFAULT 1;
ALTER TABLE consumers ADD COLUMN cable_maps TEXT NOT NULL DEFAULT '[]';
-- The last check of each diagram against each map. findings and notes are JSON; error is why the last
-- attempt failed, with the counts and findings of the last check that worked kept.
CREATE TABLE nerdgram_cable_checks (
  id INTEGER PRIMARY KEY,
  diagram_id INTEGER NOT NULL REFERENCES nerdgram_diagrams (id) ON DELETE CASCADE,
  map_path TEXT NOT NULL,
  checked_at TEXT,
  attempted_at TEXT NOT NULL,
  neighbors INTEGER NOT NULL DEFAULT 0,
  matched INTEGER NOT NULL DEFAULT 0,
  differences INTEGER NOT NULL DEFAULT 0,
  unseen INTEGER NOT NULL DEFAULT 0,
  left_out INTEGER NOT NULL DEFAULT 0,
  more INTEGER NOT NULL DEFAULT 0,
  findings TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '[]',
  error TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX nerdgram_cable_checks_one ON nerdgram_cable_checks (diagram_id, map_path);
`,
  },
  {
    id: 36,
    name: "IP and VLAN plans checked against what is in use",
    sql: `
-- After each sync NerdPoll reads the IP and VLAN plans a diagram links in NerdGram and compares
-- them with the addresses, VRFs, VLANs, and hosts it found (#130). plan_check: on or off;
-- ip_plans: the plans to use, as a JSON array of paths, for a diagram that links none.
ALTER TABLE consumers ADD COLUMN plan_check INTEGER NOT NULL DEFAULT 1;
ALTER TABLE consumers ADD COLUMN ip_plans TEXT NOT NULL DEFAULT '[]';
-- The last check of each diagram against each plan. findings is JSON; error is why the last
-- attempt failed, with the counts and findings of the last check that worked kept.
CREATE TABLE nerdgram_plan_checks (
  id INTEGER PRIMARY KEY,
  diagram_id INTEGER NOT NULL REFERENCES nerdgram_diagrams (id) ON DELETE CASCADE,
  plan_path TEXT NOT NULL,
  plan_name TEXT NOT NULL DEFAULT '',
  checked_at TEXT,
  attempted_at TEXT NOT NULL,
  addresses INTEGER NOT NULL DEFAULT 0,
  vlans INTEGER NOT NULL DEFAULT 0,
  matched INTEGER NOT NULL DEFAULT 0,
  differences INTEGER NOT NULL DEFAULT 0,
  unseen INTEGER NOT NULL DEFAULT 0,
  more INTEGER NOT NULL DEFAULT 0,
  findings TEXT NOT NULL DEFAULT '[]',
  error TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX nerdgram_plan_checks_one ON nerdgram_plan_checks (diagram_id, plan_path);
`,
  },
  {
    id: 37,
    name: "Hardware inventory from ENTITY-MIB",
    sql: `
-- Each device's hardware from ENTITY-MIB (#132): chassis, modules, power supplies, fans, and optics.
-- ent_index is entPhysicalIndex; parent_index is the nearest stored component above it (0 for none).
-- fru is 1, 0, or NULL when the agent does not say. The rows are replaced at each complete poll
-- that lists any; first_seen_at survives while the component stays.
CREATE TABLE device_components (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  ent_index INTEGER NOT NULL,
  parent_index INTEGER NOT NULL DEFAULT 0,
  class TEXT NOT NULL,
  position INTEGER,
  name TEXT NOT NULL DEFAULT '',
  descr TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  serial TEXT NOT NULL DEFAULT '',
  hardware_rev TEXT NOT NULL DEFAULT '',
  firmware_rev TEXT NOT NULL DEFAULT '',
  software_rev TEXT NOT NULL DEFAULT '',
  manufacturer TEXT NOT NULL DEFAULT '',
  fru INTEGER,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  UNIQUE (device_id, ent_index)
);
CREATE INDEX device_components_serial ON device_components (serial) WHERE serial <> '';
`,
  },
  {
    id: 38,
    name: "Networks imported from NetBox remember their site",
    sql: `
-- Network import (#133): the NetBox connection and site a network was imported from, so a later import from
-- that connection updates its targets when NetBox's prefixes change. NULL for a network not from NetBox.
ALTER TABLE networks ADD COLUMN netbox_connection_id INTEGER;
ALTER TABLE networks ADD COLUMN netbox_site_id INTEGER;
`,
  },
  {
    id: 39,
    name: "Configuration backups",
    sql: `
-- Configuration backups (#134): config_backups turns them on for a network. Off by default.
ALTER TABLE networks ADD COLUMN config_backups INTEGER NOT NULL DEFAULT 0;
-- One row per configuration that changed. text_enc is the text as the device printed it, a SecretBox value bound
-- to config_backups:<id>:text; masked_hash, the SHA-256 of the masked text, tells whether the next one changed.
-- lines_added and lines_removed count the changes from the backup before: NULL for a device's first.
CREATE TABLE config_backups (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  run_id INTEGER REFERENCES scan_runs(id) ON DELETE SET NULL,
  taken_at TEXT NOT NULL,
  command TEXT NOT NULL,
  masked_hash TEXT NOT NULL,
  line_count INTEGER NOT NULL,
  byte_count INTEGER NOT NULL,
  masked_count INTEGER NOT NULL,
  lines_added INTEGER,
  lines_removed INTEGER,
  text_enc TEXT NOT NULL
);
CREATE INDEX config_backups_device ON config_backups (device_id, id);
`,
  },
  {
    id: 40,
    name: "Single sign-on with OpenID Connect",
    sql: `
-- Single sign-on (#135). One row, id 1, written the first time an administrator saves it. client_secret_enc is a
-- SecretBox value bound to oidc_settings:1:client_secret, NULL for a public client. Groups are one per line.
CREATE TABLE oidc_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL DEFAULT '',
  issuer TEXT NOT NULL DEFAULT '',
  client_id TEXT NOT NULL DEFAULT '',
  client_secret_enc TEXT,
  scopes TEXT NOT NULL DEFAULT 'openid profile email',
  username_claim TEXT NOT NULL DEFAULT 'preferred_username',
  groups_claim TEXT NOT NULL DEFAULT 'groups',
  admin_groups TEXT NOT NULL DEFAULT '',
  viewer_groups TEXT NOT NULL DEFAULT '',
  default_role TEXT NOT NULL DEFAULT 'none' CHECK (default_role IN ('none', 'user')),
  local_sign_in TEXT NOT NULL DEFAULT 'everyone' CHECK (local_sign_in IN ('everyone', 'builtin')),
  redirect_uri TEXT NOT NULL DEFAULT '',
  allow_http INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
-- A user who signs in through the provider is linked to it by the issuer and the ID token's sub, never by name.
ALTER TABLE users ADD COLUMN oidc_issuer TEXT;
ALTER TABLE users ADD COLUMN oidc_subject TEXT;
CREATE UNIQUE INDEX users_oidc ON users (oidc_issuer, oidc_subject) WHERE oidc_subject IS NOT NULL;
`,
  },
  {
    id: 41,
    name: "Cloud tunnels' IKE settings",
    sql: `
-- VPNs checked from both ends (#136): an IPsec tunnel's IKE settings on the cloud side, as JSON (CloudIkePolicy),
-- never its pre-shared key; '' for every other link, and for tunnels read before this migration.
ALTER TABLE declared_links ADD COLUMN ike TEXT NOT NULL DEFAULT '';
`,
  },
  {
    id: 42,
    name: "NerdGram links of webhook deliveries",
    sql: `
-- NerdGram links in webhooks (#138): the diagrams a delivery links, each once, as JSON (connection, path, url),
-- so its log can open them; '[]' for deliveries made before this migration.
ALTER TABLE webhook_deliveries ADD COLUMN nerdgram TEXT NOT NULL DEFAULT '[]';
`,
  },
  {
    id: 43,
    name: "gNMI credentials",
    rebuild: true,
    sql: `
-- gNMI (#155): a new credential kind, so the table is rebuilt with it in the kind CHECK, keeping every row, id, and
-- secret as it was. A gNMI credential keeps its password in secret_enc and its client key in private_key_enc
-- (both already in SECRET_COLUMNS); its CA and client certificate are public and stored as they are.
CREATE TABLE new_credentials (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  kind TEXT NOT NULL CHECK (kind IN ('snmp_v2c', 'snmp_v3', 'ssh', 'aws', 'azure', 'gcp', 'gnmi')),
  description TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  snmp_level TEXT,
  auth_protocol TEXT,
  priv_protocol TEXT,
  snmp_context TEXT NOT NULL DEFAULT '',
  secret_enc TEXT,
  auth_key_enc TEXT,
  priv_key_enc TEXT,
  private_key_enc TEXT,
  passphrase_enc TEXT,
  cloud_role_arn TEXT NOT NULL DEFAULT '',
  external_id_enc TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  cloud_tenant TEXT NOT NULL DEFAULT '',
  gnmi_ca TEXT NOT NULL DEFAULT '',
  gnmi_client_cert TEXT NOT NULL DEFAULT '',
  gnmi_server_name TEXT NOT NULL DEFAULT '',
  gnmi_plaintext INTEGER NOT NULL DEFAULT 0 CHECK (gnmi_plaintext IN (0, 1))
);
INSERT INTO new_credentials (id, name, kind, description, username, snmp_level, auth_protocol, priv_protocol, snmp_context, secret_enc,
  auth_key_enc, priv_key_enc, private_key_enc, passphrase_enc, cloud_role_arn, external_id_enc, created_at, updated_at, cloud_tenant)
SELECT id, name, kind, description, username, snmp_level, auth_protocol, priv_protocol, snmp_context, secret_enc,
  auth_key_enc, priv_key_enc, private_key_enc, passphrase_enc, cloud_role_arn, external_id_enc, created_at, updated_at, cloud_tenant
FROM credentials;
DROP TABLE credentials;
ALTER TABLE new_credentials RENAME TO credentials;
`,
  },
  {
    id: 44,
    name: "gNMI polling",
    rebuild: true,
    sql: `
-- gNMI polling (#156): a device can be read over gNMI, so devices, neighbors, and routing_peers are rebuilt with
-- 'gnmi' in their CHECKs, keeping every row and id. A device read over gNMI keeps its management address unique,
-- as one read over SNMP or SSH does, and remembers the gNMI credential that answered. Each network gets a gNMI
-- mode (off, fallback when SNMP does not answer, or prefer gNMI over SNMP), a port, and its gNMI credentials.
CREATE TABLE new_devices (
  id INTEGER PRIMARY KEY,
  network_id INTEGER REFERENCES networks (id) ON DELETE SET NULL,
  management_ip TEXT NOT NULL DEFAULT '',
  hostname TEXT NOT NULL DEFAULT '',
  sys_name TEXT NOT NULL DEFAULT '',
  sys_descr TEXT NOT NULL DEFAULT '',
  sys_object_id TEXT NOT NULL DEFAULT '',
  sys_object_name TEXT NOT NULL DEFAULT '',
  sys_location TEXT NOT NULL DEFAULT '',
  sys_contact TEXT NOT NULL DEFAULT '',
  uptime_seconds INTEGER,
  vendor TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  os_version TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  serial TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  site TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'up' CHECK (status IN ('up', 'reachable', 'unreachable')),
  snmp_credential_id INTEGER REFERENCES credentials (id) ON DELETE SET NULL,
  ssh_credential_id INTEGER REFERENCES credentials (id) ON DELETE SET NULL,
  snmp_version TEXT NOT NULL DEFAULT '',
  ssh_host_key TEXT NOT NULL DEFAULT '',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  last_polled_at TEXT NOT NULL,
  last_scan_run_id INTEGER,
  polled_via TEXT NOT NULL DEFAULT 'snmp' CHECK (polled_via IN ('snmp', 'ssh', 'gnmi', 'aws', 'azure', 'gcp')),
  cloud_resource_id TEXT NOT NULL DEFAULT '',
  cloud_account TEXT NOT NULL DEFAULT '',
  cloud_region TEXT NOT NULL DEFAULT '',
  cloud_details TEXT NOT NULL DEFAULT '{}',
  tcp_answer TEXT NOT NULL DEFAULT '',
  stale_since TEXT,
  gnmi_credential_id INTEGER REFERENCES credentials (id) ON DELETE SET NULL
);
INSERT INTO new_devices (id, network_id, management_ip, hostname, sys_name, sys_descr, sys_object_id, sys_object_name, sys_location, sys_contact, uptime_seconds, vendor, platform, os_version, model, serial, role, site, status, snmp_credential_id, ssh_credential_id, snmp_version, ssh_host_key, first_seen_at, last_seen_at, last_polled_at, last_scan_run_id, polled_via, cloud_resource_id, cloud_account, cloud_region, cloud_details, tcp_answer, stale_since)
SELECT id, network_id, management_ip, hostname, sys_name, sys_descr, sys_object_id, sys_object_name, sys_location, sys_contact, uptime_seconds, vendor, platform, os_version, model, serial, role, site, status, snmp_credential_id, ssh_credential_id, snmp_version, ssh_host_key, first_seen_at, last_seen_at, last_polled_at, last_scan_run_id, polled_via, cloud_resource_id, cloud_account, cloud_region, cloud_details, tcp_answer, stale_since
FROM devices;
DROP TABLE devices;
ALTER TABLE new_devices RENAME TO devices;
CREATE INDEX devices_network ON devices (network_id);
CREATE INDEX devices_sys_name ON devices (sys_name COLLATE NOCASE);
CREATE UNIQUE INDEX devices_management_ip ON devices (management_ip) WHERE polled_via IN ('snmp', 'ssh', 'gnmi');
CREATE UNIQUE INDEX devices_cloud_resource ON devices (cloud_resource_id) WHERE cloud_resource_id <> '';
CREATE INDEX devices_serial ON devices (serial);
CREATE TRIGGER devices_id_high_water AFTER DELETE ON devices
BEGIN
  INSERT INTO id_high_water (name, value) VALUES ('devices', OLD.id)
    ON CONFLICT (name) DO UPDATE SET value = MAX(value, excluded.value);
END;

CREATE TABLE new_neighbors (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  protocol TEXT NOT NULL CHECK (protocol IN ('cdp', 'lldp')),
  source TEXT NOT NULL CHECK (source IN ('snmp', 'ssh', 'gnmi')),
  local_interface TEXT NOT NULL DEFAULT '',
  remote_name TEXT NOT NULL DEFAULT '',
  remote_interface TEXT NOT NULL DEFAULT '',
  remote_platform TEXT NOT NULL DEFAULT '',
  remote_ip TEXT NOT NULL DEFAULT '',
  remote_chassis_id TEXT NOT NULL DEFAULT '',
  remote_capabilities TEXT NOT NULL DEFAULT '',
  remote_ip_source TEXT NOT NULL DEFAULT ''
);
INSERT INTO new_neighbors (id, device_id, protocol, source, local_interface, remote_name, remote_interface, remote_platform, remote_ip, remote_chassis_id, remote_capabilities, remote_ip_source)
SELECT id, device_id, protocol, source, local_interface, remote_name, remote_interface, remote_platform, remote_ip, remote_chassis_id, remote_capabilities, remote_ip_source
FROM neighbors;
DROP TABLE neighbors;
ALTER TABLE new_neighbors RENAME TO neighbors;
CREATE INDEX neighbors_device ON neighbors (device_id);

CREATE TABLE new_routing_peers (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  protocol TEXT NOT NULL CHECK (protocol IN ('bgp', 'ospf')),
  source TEXT NOT NULL CHECK (source IN ('snmp', 'ssh', 'gnmi', 'aws', 'azure', 'gcp')),
  local_interface TEXT NOT NULL DEFAULT '',
  local_address TEXT NOT NULL DEFAULT '',
  remote_address TEXT NOT NULL DEFAULT '',
  remote_id TEXT NOT NULL DEFAULT '',
  remote_as INTEGER,
  state TEXT NOT NULL DEFAULT '',
  up INTEGER NOT NULL DEFAULT 0,
  local_as INTEGER,
  vrf TEXT NOT NULL DEFAULT '',
  local_id TEXT NOT NULL DEFAULT ''
);
INSERT INTO new_routing_peers (id, device_id, protocol, source, local_interface, local_address, remote_address, remote_id, remote_as, state, up, local_as, vrf, local_id)
SELECT id, device_id, protocol, source, local_interface, local_address, remote_address, remote_id, remote_as, state, up, local_as, vrf, local_id
FROM routing_peers;
DROP TABLE routing_peers;
ALTER TABLE new_routing_peers RENAME TO routing_peers;
CREATE INDEX routing_peers_device ON routing_peers (device_id);

ALTER TABLE networks ADD COLUMN gnmi_mode TEXT NOT NULL DEFAULT 'off' CHECK (gnmi_mode IN ('off', 'fallback', 'prefer'));
ALTER TABLE networks ADD COLUMN gnmi_port INTEGER NOT NULL DEFAULT 9339;
ALTER TABLE networks ADD COLUMN gnmi_credential_ids TEXT NOT NULL DEFAULT '[]';
`,
  },
  {
    id: 45,
    name: "Cluster nodes",
    sql: `
-- Distributed nodes (#162). The cluster this database belongs to, at most one, with the authority that signs its
-- nodes' certificates. Which node this installation is stands in node.json, not here: the masters share this data.
CREATE TABLE cluster (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  cluster_id TEXT NOT NULL,
  name TEXT NOT NULL,
  ca_certificate TEXT NOT NULL,
  ca_key_enc TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 1,
  active_node_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE cluster_nodes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('master', 'slave')),
  address TEXT NOT NULL DEFAULT '',
  public_key_sha256 TEXT NOT NULL UNIQUE,
  version TEXT NOT NULL DEFAULT '',
  last_ip TEXT NOT NULL DEFAULT '',
  last_seen_at TEXT,
  joined_at TEXT NOT NULL
);
CREATE TABLE cluster_join_tokens (
  id TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('master', 'slave')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
`,
  },
  {
    id: 46,
    name: "Which nodes poll a network",
    sql: `
-- Distributed nodes (#163). poll_nodes: a JSON list of node ids, "master" for whichever master is active, or "all".
-- An empty list is a network whose only node was removed. polled_node: the name of the node that last read the device.
ALTER TABLE networks ADD COLUMN poll_nodes TEXT NOT NULL DEFAULT '["master"]';
ALTER TABLE devices ADD COLUMN polled_node TEXT NOT NULL DEFAULT '';
`,
  },
  {
    id: 47,
    name: "The HA master",
    sql: `
-- Distributed nodes (#165). auto_takeover: whether the HA master takes over by itself when the master is silent.
ALTER TABLE cluster ADD COLUMN auto_takeover INTEGER NOT NULL DEFAULT 1;
-- On the HA master only, and never copied: how far its copy of the master's database is.
CREATE TABLE cluster_replica (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  stream TEXT NOT NULL,
  seq INTEGER NOT NULL,
  copied_at TEXT NOT NULL
);
`,
  },
  {
    id: 48,
    name: "Nodes that went offline",
    sql: `
-- Distributed nodes (#166). told_offline: the webhooks were told that this node is offline, so they are told when it is back.
ALTER TABLE cluster_nodes ADD COLUMN told_offline INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    id: 49,
    name: "Join tokens that replace a node",
    sql: `
-- Distributed nodes (#173). replaces: the slave whose place the machine that joins takes, or empty for a new node.
ALTER TABLE cluster_join_tokens ADD COLUMN replaces TEXT NOT NULL DEFAULT '';
`,
  },
  {
    id: 50,
    name: "What the post-quantum migration plan goes by",
    sql: `
-- CBOM (#187). priority: a high value asset, a high impact system, or one with highly sensitive data (OMB M-26-15).
-- secret_years: how long the network's or device's data must stay secret. A device's NULL is as its network.
CREATE TABLE crypto_network_plans (
  network_id INTEGER PRIMARY KEY REFERENCES networks (id) ON DELETE CASCADE,
  priority INTEGER NOT NULL DEFAULT 0,
  secret_years INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE crypto_device_plans (
  device_id INTEGER PRIMARY KEY REFERENCES devices (id) ON DELETE CASCADE,
  priority INTEGER,
  secret_years INTEGER
);
`,
  },
  {
    id: 51,
    name: "The CBOM over time, and CBOMs from other tools",
    sql: `
-- CBOM history (#188): a network's CBOM after a crypto scan, or when an administrator took it (taken_by).
-- counts is JSON for the trend; bom is the CycloneDX file, gzipped, NULL once it is too old to be kept whole.
CREATE TABLE crypto_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  network_id INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
  taken_at TEXT NOT NULL,
  taken_by TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  counts TEXT NOT NULL,
  bom BLOB
);
CREATE INDEX crypto_snapshots_network ON crypto_snapshots (network_id, id);
-- CBOMs from other tools (#189): what NerdPoll rebuilt of each file, gzipped, never the file itself.
CREATE TABLE crypto_imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  device_id INTEGER REFERENCES devices (id) ON DELETE SET NULL,
  spec_version TEXT NOT NULL,
  tool TEXT NOT NULL,
  subject TEXT NOT NULL,
  made_at TEXT NOT NULL,
  assets INTEGER NOT NULL,
  weak INTEGER NOT NULL,
  vulnerable INTEGER NOT NULL,
  imported_at TEXT NOT NULL,
  imported_by TEXT NOT NULL,
  bom BLOB NOT NULL
);
CREATE INDEX crypto_imports_device ON crypto_imports (device_id);
`,
  },
  {
    id: 52,
    name: "AI identification of hosts that are not polled",
    sql: `
-- AI identification (#199), off until an administrator turns it on. No row: every default.
CREATE TABLE ai_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0,
  provider TEXT NOT NULL DEFAULT '',
  include_names INTEGER NOT NULL DEFAULT 1,
  after_scans INTEGER NOT NULL DEFAULT 0,
  max_hosts INTEGER NOT NULL DEFAULT 50,
  timeout_seconds INTEGER NOT NULL DEFAULT 180
);
-- One row for each provider an administrator set up, with a key of its own: a key never goes to another provider.
-- confirmed_at: an administrator confirmed that clues may leave the network for it.
CREATE TABLE ai_providers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL UNIQUE,
  url TEXT NOT NULL DEFAULT '',
  allow_http INTEGER NOT NULL DEFAULT 0,
  model TEXT NOT NULL DEFAULT '',
  key_enc TEXT,
  confirmed_at TEXT,
  confirmed_by TEXT NOT NULL DEFAULT '',
  tested_at TEXT,
  test_ok INTEGER NOT NULL DEFAULT 0,
  test_message TEXT NOT NULL DEFAULT ''
);
CREATE TABLE ai_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  status TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  hosts INTEGER NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  suggested INTEGER NOT NULL DEFAULT 0,
  unknown INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  finished_at TEXT
);
-- What a model suggested a host is, and what a person decided. Never a fact the crypto inventory goes by.
-- cited is JSON, the clues it went by as they were; clues_hash tells whether what is known changed since.
CREATE TABLE ai_identities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  network_id INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
  address TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('suggested', 'unknown', 'failed', 'accepted', 'rejected')),
  vendor TEXT NOT NULL DEFAULT '',
  product TEXT NOT NULL DEFAULT '',
  operating_system TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'other',
  confidence TEXT NOT NULL DEFAULT 'low',
  named INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  cited TEXT NOT NULL DEFAULT '[]',
  clues_hash TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  made_at TEXT NOT NULL,
  corrected INTEGER NOT NULL DEFAULT 0,
  decided_at TEXT,
  decided_by TEXT NOT NULL DEFAULT '',
  UNIQUE (network_id, address)
);
`,
  },
  {
    id: 53,
    name: "Polling agents on network devices",
    sql: `
-- A polling agent (#205) is a slave without the rest of NerdPoll. '' for a whole one.
ALTER TABLE cluster_nodes ADD COLUMN kind TEXT NOT NULL DEFAULT '';
-- The agents NerdPoll installed on devices itself (#207). settings is JSON: the port, the addresses, and the resources.
-- join_token is the id of the join token it was given, not the token. log is what was done, one line each, without the token.
CREATE TABLE agent_installs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  node_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  platform TEXT NOT NULL,
  address TEXT NOT NULL,
  ssh_credential_id INTEGER REFERENCES credentials (id) ON DELETE SET NULL,
  host_key TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  settings TEXT NOT NULL,
  file TEXT NOT NULL DEFAULT '',
  join_token TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('working', 'installed', 'failed')),
  action TEXT NOT NULL CHECK (action IN ('install', 'update', 'remove')),
  error TEXT NOT NULL DEFAULT '',
  log TEXT NOT NULL DEFAULT '',
  started_by TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  UNIQUE (address)
);
`,
  },
  {
    id: 54,
    name: "Where links to NerdGram point",
    sql: `
-- The address people open NerdGram at, when it is not the one NerdPoll sends to (#215). '' uses base_url. Nothing is sent there.
ALTER TABLE consumers ADD COLUMN link_url TEXT NOT NULL DEFAULT '';
`,
  },
  {
    id: 55,
    name: "HTTPS",
    sql: `
-- This node's own certificate (#218), one at most. The certificates are PEM. intermediates are the CAs between it and root, '' for none.
-- told is the last thing said about its expiry: '', expiring, or expired.
CREATE TABLE https_identity (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  certificate TEXT NOT NULL,
  intermediates TEXT NOT NULL DEFAULT '',
  root TEXT NOT NULL,
  public_authority INTEGER NOT NULL DEFAULT 0 CHECK (public_authority IN (0, 1)),
  private_key_enc TEXT NOT NULL,
  added_at TEXT NOT NULL,
  added_by TEXT NOT NULL,
  told TEXT NOT NULL DEFAULT ''
);
-- The trust store: CAs this node trusts besides the public ones when it connects out.
CREATE TABLE https_authorities (
  fingerprint TEXT PRIMARY KEY,
  certificate TEXT NOT NULL,
  added_at TEXT NOT NULL,
  added_by TEXT NOT NULL
);
`,
  },
  {
    id: 56,
    name: "Generated certificates and the expiry check",
    sql: `
-- generated: NerdPoll made this certificate itself (#223). auto_renew: it makes the next one by itself too.
-- checked_at and checked_days are the last daily look at the expiry and the days that were left (#224), '' and 0 before the first.
ALTER TABLE https_identity ADD COLUMN generated INTEGER NOT NULL DEFAULT 0 CHECK (generated IN (0, 1));
ALTER TABLE https_identity ADD COLUMN auto_renew INTEGER NOT NULL DEFAULT 0 CHECK (auto_renew IN (0, 1));
ALTER TABLE https_identity ADD COLUMN checked_at TEXT NOT NULL DEFAULT '';
ALTER TABLE https_identity ADD COLUMN checked_days INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    id: 57,
    name: "Hosts that discovery finds and cannot poll",
    sql: `
-- Addresses that answered TCP in a discovery scan but took neither SNMP nor SSH (#238), and no device is known at.
-- answer is what the management ports said, such as '22 open, 443 refused'.
CREATE TABLE answering_hosts (
  network_id INTEGER NOT NULL REFERENCES networks (id) ON DELETE CASCADE,
  address TEXT NOT NULL,
  answer TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (network_id, address)
);
-- after_discovery: ask after each discovery scan too. include_labels: VLAN names and port descriptions may be sent.
-- draw_accepted: accepted hosts are drawn on the Map, in NerdGram's diagrams, and in the topology export and feeds.
ALTER TABLE ai_settings ADD COLUMN after_discovery INTEGER NOT NULL DEFAULT 0 CHECK (after_discovery IN (0, 1));
ALTER TABLE ai_settings ADD COLUMN include_labels INTEGER NOT NULL DEFAULT 0 CHECK (include_labels IN (0, 1));
ALTER TABLE ai_settings ADD COLUMN draw_accepted INTEGER NOT NULL DEFAULT 1 CHECK (draw_accepted IN (0, 1));
`,
  },
  {
    id: 58,
    name: "Every address a device holds",
    sql: `
-- Each interface's addresses (#253), one row each, so an address finds its device through an index. The triggers keep it as
-- interfaces come and go: a migration that rebuilds interfaces must make them again. local: link-local, loopback, or
-- unspecified, which names no device.
CREATE TABLE device_addresses (
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  if_index INTEGER NOT NULL,
  address TEXT NOT NULL,
  local INTEGER NOT NULL DEFAULT 0 CHECK (local IN (0, 1)),
  PRIMARY KEY (device_id, if_index, address)
);
CREATE INDEX device_addresses_address ON device_addresses (address);
CREATE INDEX devices_management_address ON devices (management_ip);
CREATE TRIGGER interfaces_addresses_insert AFTER INSERT ON interfaces
BEGIN
  DELETE FROM device_addresses WHERE device_id = NEW.device_id AND if_index = NEW.if_index;
  INSERT OR IGNORE INTO device_addresses (device_id, if_index, address, local)
    SELECT NEW.device_id, NEW.if_index, address,
        address LIKE '127.%' OR address LIKE '169.254.%' OR address IN ('0.0.0.0', '::', '::1') OR address GLOB 'fe[89ab]?:*'
      FROM (SELECT CASE a.type WHEN 'object' THEN json_extract(a.value, '$.address') END AS address
              FROM json_each(CASE WHEN json_valid(NEW.ipv4) THEN NEW.ipv4 ELSE '[]' END) a
            UNION SELECT CASE a.type WHEN 'object' THEN json_extract(a.value, '$.address') END
              FROM json_each(CASE WHEN json_valid(NEW.ipv6) THEN NEW.ipv6 ELSE '[]' END) a)
     WHERE address <> '';
END;
CREATE TRIGGER interfaces_addresses_update AFTER UPDATE OF device_id, if_index, ipv4, ipv6 ON interfaces
BEGIN
  DELETE FROM device_addresses WHERE device_id = OLD.device_id AND if_index = OLD.if_index;
  INSERT OR IGNORE INTO device_addresses (device_id, if_index, address, local)
    SELECT NEW.device_id, NEW.if_index, address,
        address LIKE '127.%' OR address LIKE '169.254.%' OR address IN ('0.0.0.0', '::', '::1') OR address GLOB 'fe[89ab]?:*'
      FROM (SELECT CASE a.type WHEN 'object' THEN json_extract(a.value, '$.address') END AS address
              FROM json_each(CASE WHEN json_valid(NEW.ipv4) THEN NEW.ipv4 ELSE '[]' END) a
            UNION SELECT CASE a.type WHEN 'object' THEN json_extract(a.value, '$.address') END
              FROM json_each(CASE WHEN json_valid(NEW.ipv6) THEN NEW.ipv6 ELSE '[]' END) a)
     WHERE address <> '';
END;
CREATE TRIGGER interfaces_addresses_delete AFTER DELETE ON interfaces
BEGIN
  DELETE FROM device_addresses WHERE device_id = OLD.device_id AND if_index = OLD.if_index;
END;
-- The interfaces stored already, through the trigger.
UPDATE interfaces SET ipv4 = ipv4;
`,
  },
  {
    id: 59,
    name: "SSH host key changes",
    sql: `
-- When a device first presented another SSH host key than the one stored (#254), or '' while it does not.
ALTER TABLE devices ADD COLUMN host_key_changed_at TEXT NOT NULL DEFAULT '';
`,
  },
  {
    id: 60,
    name: "One history for scans, crypto scans, and checks",
    sql: `
-- What found the change (#256): scan (a discovery scan, run_id), crypto (a crypto scan, crypto_scan_id), or check (NerdGram's cable maps and IP plans).
ALTER TABLE change_events ADD COLUMN source TEXT NOT NULL DEFAULT 'scan';
ALTER TABLE change_events ADD COLUMN crypto_scan_id INTEGER;
-- Which difference from a cable map or plan this is, so that several diagrams record it once.
ALTER TABLE change_events ADD COLUMN change_key TEXT NOT NULL DEFAULT '';
CREATE INDEX change_events_source ON change_events (source, at);
CREATE INDEX change_events_key ON change_events (change_key) WHERE change_key <> '';
-- Differences the last check could not see, neither found nor cleared. JSON.
ALTER TABLE nerdgram_cable_checks ADD COLUMN pending TEXT NOT NULL DEFAULT '[]';
ALTER TABLE nerdgram_plan_checks ADD COLUMN pending TEXT NOT NULL DEFAULT '[]';
`,
  },
  {
    id: 61,
    name: "Hosts named by hand and from IP plans",
    sql: `
-- Who or what named a host (#259, #260): ai (a model, accepted by a person), person (by hand), or plan (an IP plan of NerdGram, taken by a person).
ALTER TABLE ai_identities ADD COLUMN source TEXT NOT NULL DEFAULT 'ai' CHECK (source IN ('ai', 'person', 'plan'));
-- What the plan calls it, and which plan. '' for the other two.
ALTER TABLE ai_identities ADD COLUMN planned_name TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_identities ADD COLUMN plan_path TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_identities ADD COLUMN plan_name TEXT NOT NULL DEFAULT '';
-- What a person changed is that person's word, not the model's.
UPDATE ai_identities SET source = 'person' WHERE corrected = 1 AND status = 'accepted';
-- The plan's names of hosts NerdPoll knows of and does not poll, as of the last check. JSON.
ALTER TABLE nerdgram_plan_checks ADD COLUMN hosts TEXT NOT NULL DEFAULT '[]';
`,
  },
  {
    id: 62,
    name: "Webhooks limited to networks and sites",
    sql: `
-- Which networks' events a webhook gets (#272): every one, or those of network_ids. JSON: network ids, and site names ([] is every site).
ALTER TABLE webhooks ADD COLUMN all_networks INTEGER NOT NULL DEFAULT 1;
ALTER TABLE webhooks ADD COLUMN network_ids TEXT NOT NULL DEFAULT '[]';
ALTER TABLE webhooks ADD COLUMN sites TEXT NOT NULL DEFAULT '[]';
`,
  },
  {
    id: 63,
    name: "Accepted findings",
    sql: `
-- Findings an administrator lets stand (#273): crypto (a crypto finding), check (a difference from NerdGram's plans), or config (a device that breaks a configuration rule).
-- finding_key is the rule and the place, never a row a scan may write again. last_day is a date (UTC), or '' for no end.
CREATE TABLE accepted_findings (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('crypto', 'check', 'config')),
  finding_key TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,
  last_day TEXT NOT NULL DEFAULT '',
  accepted_by TEXT NOT NULL DEFAULT '',
  accepted_at TEXT NOT NULL,
  network_id INTEGER REFERENCES networks (id) ON DELETE CASCADE,
  device_id INTEGER REFERENCES devices (id) ON DELETE CASCADE,
  UNIQUE (source, finding_key)
);
CREATE INDEX accepted_findings_network ON accepted_findings (network_id);
CREATE INDEX accepted_findings_device ON accepted_findings (device_id);
`,
  },
  {
    id: 64,
    name: "Configuration rules",
    sql: `
-- Lines each device's configuration must have, or must not have (#275). must_have and must_not_have are JSON lists of lines, where * is any characters; none holds a secret.
-- section is the heading of the sections to look in, or '' for the whole configuration. network_id NULL and '' are any. A rule of one network goes with it.
-- version goes up with every change, so a check of the rule as it was keeps nothing.
CREATE TABLE config_rules (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  must_have TEXT NOT NULL DEFAULT '[]',
  must_not_have TEXT NOT NULL DEFAULT '[]',
  section TEXT NOT NULL DEFAULT '',
  network_id INTEGER REFERENCES networks (id) ON DELETE CASCADE,
  site TEXT NOT NULL DEFAULT '',
  vendor TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX config_rules_network ON config_rules (network_id);
-- How each device's newest backup stood to each rule when last checked. No row: not checked. problems is JSON: the rule's own lines and line numbers, never the configuration's text.
-- backup_id is no reference: the verdict outlives a backup that is no longer kept, so that the next one can tell a change.
CREATE TABLE config_rule_results (
  rule_id INTEGER NOT NULL REFERENCES config_rules (id) ON DELETE CASCADE,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  backup_id INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('follows', 'breaks', 'nothing')),
  problems TEXT NOT NULL DEFAULT '[]',
  more INTEGER NOT NULL DEFAULT 0,
  checked_at TEXT NOT NULL,
  PRIMARY KEY (rule_id, device_id)
);
CREATE INDEX config_rule_results_device ON config_rule_results (device_id);
`,
  },
  {
    id: 65,
    name: "Certificate signing request",
    sql: `
-- The one request that waits for a CA's signature (#278), with its key. It is gone once its certificate is stored.
-- names and subject are JSON. public_key is PEM: a certificate belongs to the request when it holds the same one.
CREATE TABLE https_request (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  names TEXT NOT NULL,
  subject TEXT NOT NULL,
  key_kind TEXT NOT NULL,
  csr TEXT NOT NULL,
  public_key TEXT NOT NULL,
  private_key_enc TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);
`,
  },
  {
    id: 66,
    name: "Operator role",
    rebuild: true,
    sql: `
-- A role between viewer and administrator (#285): users is rebuilt to allow 'operator'. Nobody's role changes.
CREATE TABLE new_users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('admin', 'operator', 'user')),
  is_builtin INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0,
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  password_changed_at TEXT,
  mfa_enabled INTEGER NOT NULL DEFAULT 0,
  mfa_secret_enc TEXT,
  mfa_pending_secret_enc TEXT,
  mfa_last_counter INTEGER,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  oidc_issuer TEXT,
  oidc_subject TEXT
);
INSERT INTO new_users (id, username, first_name, last_name, email, phone, notes, role, is_builtin, disabled, password_hash, must_change_password, password_changed_at,
  mfa_enabled, mfa_secret_enc, mfa_pending_secret_enc, mfa_last_counter, failed_logins, locked_until, last_login_at, created_at, updated_at, oidc_issuer, oidc_subject)
SELECT id, username, first_name, last_name, email, phone, notes, role, is_builtin, disabled, password_hash, must_change_password, password_changed_at,
  mfa_enabled, mfa_secret_enc, mfa_pending_secret_enc, mfa_last_counter, failed_logins, locked_until, last_login_at, created_at, updated_at, oidc_issuer, oidc_subject FROM users;
DROP TABLE users;
ALTER TABLE new_users RENAME TO users;
CREATE UNIQUE INDEX users_one_builtin ON users (is_builtin) WHERE is_builtin = 1;
CREATE UNIQUE INDEX users_oidc ON users (oidc_issuer, oidc_subject) WHERE oidc_subject IS NOT NULL;
-- The groups whose members single sign-on makes operators, one per line.
ALTER TABLE oidc_settings ADD COLUMN operator_groups TEXT NOT NULL DEFAULT '';
`,
  },
  {
    id: 67,
    name: "Vendor names from MIBs",
    sql: `
-- A person's name for a vendor NerdPoll knows only from an imported MIB (#286), in place of the one the MIB gives.
CREATE TABLE mib_vendors (
  enterprise INTEGER PRIMARY KEY,
  name TEXT NOT NULL
);
`,
  },
  {
    id: 68,
    name: "Access points, redundancy, EIGRP, and IS-IS",
    rebuild: true,
    sql: `
-- The access points a wireless controller manages (#295). device_id is the controller. None is a device of its own.
CREATE TABLE access_points (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  mac TEXT NOT NULL,
  ethernet_mac TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  serial TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT '',
  os_version TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '' CHECK (status IN ('', 'up', 'down')),
  UNIQUE (device_id, mac)
);

-- Shared gateway addresses and firewall pairs (#296): one row for each group or pair a device is in. addresses is a JSON
-- array of texts, and peers one of {name, serial, address, state}.
CREATE TABLE redundancy (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('hsrp', 'vrrp', 'ha')),
  interface TEXT NOT NULL DEFAULT '',
  group_id INTEGER,
  addresses TEXT NOT NULL DEFAULT '[]',
  role TEXT NOT NULL DEFAULT '' CHECK (role IN ('', 'active', 'standby')),
  state TEXT NOT NULL DEFAULT '',
  priority INTEGER,
  unit TEXT NOT NULL DEFAULT '' CHECK (unit IN ('', 'primary', 'secondary')),
  mode TEXT NOT NULL DEFAULT '',
  peers TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX redundancy_device ON redundancy (device_id);

-- routing_peers is rebuilt to allow EIGRP and IS-IS (#297).
CREATE TABLE new_routing_peers (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  protocol TEXT NOT NULL CHECK (protocol IN ('bgp', 'ospf', 'eigrp', 'isis')),
  source TEXT NOT NULL CHECK (source IN ('snmp', 'ssh', 'gnmi', 'aws', 'azure', 'gcp')),
  local_interface TEXT NOT NULL DEFAULT '',
  local_address TEXT NOT NULL DEFAULT '',
  remote_address TEXT NOT NULL DEFAULT '',
  remote_id TEXT NOT NULL DEFAULT '',
  remote_as INTEGER,
  state TEXT NOT NULL DEFAULT '',
  up INTEGER NOT NULL DEFAULT 0,
  local_as INTEGER,
  vrf TEXT NOT NULL DEFAULT '',
  local_id TEXT NOT NULL DEFAULT ''
);
INSERT INTO new_routing_peers (id, device_id, protocol, source, local_interface, local_address, remote_address, remote_id, remote_as, state, up, local_as, vrf, local_id)
SELECT id, device_id, protocol, source, local_interface, local_address, remote_address, remote_id, remote_as, state, up, local_as, vrf, local_id
FROM routing_peers;
DROP TABLE routing_peers;
ALTER TABLE new_routing_peers RENAME TO routing_peers;
CREATE INDEX routing_peers_device ON routing_peers (device_id);
`,
  },
  {
    id: 69,
    name: "Spanning tree and MLAG pairs",
    rebuild: true,
    sql: `
-- Each switch's place in its spanning tree (#300). blocked is a JSON array of {interface, state}: its ports that are up and do not forward.
CREATE TABLE spanning_tree (
  device_id INTEGER PRIMARY KEY REFERENCES devices (id) ON DELETE CASCADE,
  bridge_mac TEXT NOT NULL DEFAULT '',
  root_mac TEXT NOT NULL,
  root_priority INTEGER NOT NULL DEFAULT 0,
  root_cost INTEGER,
  root_port TEXT NOT NULL DEFAULT '',
  blocked TEXT NOT NULL DEFAULT '[]'
);

-- redundancy is rebuilt to allow MLAG pairs (#301). ports is a JSON array: the port-channels such a pair shares.
CREATE TABLE new_redundancy (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('hsrp', 'vrrp', 'ha', 'mlag')),
  interface TEXT NOT NULL DEFAULT '',
  group_id INTEGER,
  addresses TEXT NOT NULL DEFAULT '[]',
  role TEXT NOT NULL DEFAULT '' CHECK (role IN ('', 'active', 'standby')),
  state TEXT NOT NULL DEFAULT '',
  priority INTEGER,
  unit TEXT NOT NULL DEFAULT '' CHECK (unit IN ('', 'primary', 'secondary')),
  mode TEXT NOT NULL DEFAULT '',
  peers TEXT NOT NULL DEFAULT '[]',
  ports TEXT NOT NULL DEFAULT '[]'
);
INSERT INTO new_redundancy (id, device_id, kind, interface, group_id, addresses, role, state, priority, unit, mode, peers)
SELECT id, device_id, kind, interface, group_id, addresses, role, state, priority, unit, mode, peers FROM redundancy;
DROP TABLE redundancy;
ALTER TABLE new_redundancy RENAME TO redundancy;
CREATE INDEX redundancy_device ON redundancy (device_id);
`,
  },
  {
    id: 70,
    name: "facts and history of cluster nodes",
    sql: `
-- What each node last said about itself (#314), as JSON. Empty until it did.
ALTER TABLE cluster_nodes ADD COLUMN facts TEXT NOT NULL DEFAULT '';

-- What happened to each node of the cluster (#314). It goes with the node.
CREATE TABLE cluster_events (
  id INTEGER PRIMARY KEY,
  node_id TEXT NOT NULL REFERENCES cluster_nodes (id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX cluster_events_node ON cluster_events (node_id, id);
`,
  },
  {
    id: 71,
    name: "Controllers",
    rebuild: true,
    sql: `
-- Controllers (#305): devices read from a controller's API instead of from each device. credentials, networks, devices,
-- and neighbors are rebuilt with the products in their CHECKs, keeping every row, id, and secret. The list names every
-- product planned in #310, so that adding one does not rebuild these tables again. A credential gets the controller's
-- address. A device gets its ID in the controller, the site or network it is in there (its ID and
-- name), and its MAC address; a neighbor
-- that is itself one of the controller's devices gets that device's ID. A device NerdPoll polls itself can have a
-- controller_id too: the controller lists the same device, and its row stays one.
CREATE TABLE new_credentials (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  kind TEXT NOT NULL CHECK (kind IN ('snmp_v2c', 'snmp_v3', 'ssh', 'aws', 'azure', 'gcp', 'gnmi',
    'unifi', 'meraki', 'mist', 'aruba_central', 'catalyst_center', 'vcenter', 'proxmox')),
  description TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  snmp_level TEXT,
  auth_protocol TEXT,
  priv_protocol TEXT,
  snmp_context TEXT NOT NULL DEFAULT '',
  secret_enc TEXT,
  auth_key_enc TEXT,
  priv_key_enc TEXT,
  private_key_enc TEXT,
  passphrase_enc TEXT,
  cloud_role_arn TEXT NOT NULL DEFAULT '',
  external_id_enc TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  cloud_tenant TEXT NOT NULL DEFAULT '',
  gnmi_ca TEXT NOT NULL DEFAULT '',
  gnmi_client_cert TEXT NOT NULL DEFAULT '',
  gnmi_server_name TEXT NOT NULL DEFAULT '',
  gnmi_plaintext INTEGER NOT NULL DEFAULT 0 CHECK (gnmi_plaintext IN (0, 1)),
  controller_url TEXT NOT NULL DEFAULT ''
);
INSERT INTO new_credentials (id, name, kind, description, username, snmp_level, auth_protocol, priv_protocol, snmp_context, secret_enc, auth_key_enc, priv_key_enc,
  private_key_enc, passphrase_enc, cloud_role_arn, external_id_enc, created_at, updated_at, cloud_tenant, gnmi_ca, gnmi_client_cert,
  gnmi_server_name, gnmi_plaintext)
SELECT id, name, kind, description, username, snmp_level, auth_protocol, priv_protocol, snmp_context, secret_enc, auth_key_enc, priv_key_enc,
  private_key_enc, passphrase_enc, cloud_role_arn, external_id_enc, created_at, updated_at, cloud_tenant, gnmi_ca, gnmi_client_cert,
  gnmi_server_name, gnmi_plaintext
FROM credentials;
DROP TABLE credentials;
ALTER TABLE new_credentials RENAME TO credentials;

CREATE TABLE new_networks (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  site TEXT NOT NULL DEFAULT '',
  targets TEXT NOT NULL,
  exclusions TEXT NOT NULL DEFAULT '',
  snmp_credential_ids TEXT NOT NULL DEFAULT '[]',
  ssh_credential_ids TEXT NOT NULL DEFAULT '[]',
  ssh_mode TEXT NOT NULL DEFAULT 'off' CHECK (ssh_mode IN ('off', 'fallback', 'always')),
  snmp_port INTEGER NOT NULL DEFAULT 161,
  snmp_timeout_ms INTEGER NOT NULL DEFAULT 2000,
  snmp_retries INTEGER NOT NULL DEFAULT 1,
  concurrency INTEGER NOT NULL DEFAULT 32,
  crawl_neighbors INTEGER NOT NULL DEFAULT 0,
  crawl_scope TEXT NOT NULL DEFAULT '',
  crawl_depth INTEGER NOT NULL DEFAULT 2,
  schedule_enabled INTEGER NOT NULL DEFAULT 0,
  schedule_minutes INTEGER NOT NULL DEFAULT 1440,
  next_run_at TEXT,
  last_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ssh_discovery INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'devices' CHECK (kind IN ('devices', 'aws', 'azure', 'gcp',
    'unifi', 'meraki', 'mist', 'aruba_central', 'catalyst_center', 'vcenter', 'proxmox')),
  cloud_credential_id INTEGER,
  cloud_scope TEXT NOT NULL DEFAULT '',
  include_instances INTEGER NOT NULL DEFAULT 0,
  collect_endpoints INTEGER NOT NULL DEFAULT 0,
  stale_after_days INTEGER NOT NULL DEFAULT 0,
  remove_after_days INTEGER NOT NULL DEFAULT 0,
  omit_stale INTEGER NOT NULL DEFAULT 0,
  crypto_allowed INTEGER NOT NULL DEFAULT 0,
  crypto_authorized_by TEXT NOT NULL DEFAULT '',
  crypto_authorized_at TEXT,
  crypto_port_tier TEXT NOT NULL DEFAULT 'default',
  crypto_custom_ports TEXT NOT NULL DEFAULT '',
  crypto_schedule_enabled INTEGER NOT NULL DEFAULT 0,
  crypto_schedule_minutes INTEGER NOT NULL DEFAULT 10080,
  crypto_schedule_scope TEXT NOT NULL DEFAULT 'devices',
  crypto_next_run_at TEXT,
  crypto_last_run_at TEXT,
  crypto_udp INTEGER NOT NULL DEFAULT 0,
  netbox_connection_id INTEGER,
  netbox_site_id INTEGER,
  config_backups INTEGER NOT NULL DEFAULT 0,
  gnmi_mode TEXT NOT NULL DEFAULT 'off' CHECK (gnmi_mode IN ('off', 'fallback', 'prefer')),
  gnmi_port INTEGER NOT NULL DEFAULT 9339,
  gnmi_credential_ids TEXT NOT NULL DEFAULT '[]',
  poll_nodes TEXT NOT NULL DEFAULT '["master"]'
);
INSERT INTO new_networks (id, name, description, site, targets, exclusions, snmp_credential_ids, ssh_credential_ids, ssh_mode, snmp_port, snmp_timeout_ms,
  snmp_retries, concurrency, crawl_neighbors, crawl_scope, crawl_depth, schedule_enabled, schedule_minutes, next_run_at, last_run_at,
  created_at, updated_at, ssh_discovery, kind, cloud_credential_id, cloud_scope, include_instances, collect_endpoints, stale_after_days,
  remove_after_days, omit_stale, crypto_allowed, crypto_authorized_by, crypto_authorized_at, crypto_port_tier, crypto_custom_ports,
  crypto_schedule_enabled, crypto_schedule_minutes, crypto_schedule_scope, crypto_next_run_at, crypto_last_run_at, crypto_udp,
  netbox_connection_id, netbox_site_id, config_backups, gnmi_mode, gnmi_port, gnmi_credential_ids, poll_nodes)
SELECT id, name, description, site, targets, exclusions, snmp_credential_ids, ssh_credential_ids, ssh_mode, snmp_port, snmp_timeout_ms,
  snmp_retries, concurrency, crawl_neighbors, crawl_scope, crawl_depth, schedule_enabled, schedule_minutes, next_run_at, last_run_at,
  created_at, updated_at, ssh_discovery, kind, cloud_credential_id, cloud_scope, include_instances, collect_endpoints, stale_after_days,
  remove_after_days, omit_stale, crypto_allowed, crypto_authorized_by, crypto_authorized_at, crypto_port_tier, crypto_custom_ports,
  crypto_schedule_enabled, crypto_schedule_minutes, crypto_schedule_scope, crypto_next_run_at, crypto_last_run_at, crypto_udp,
  netbox_connection_id, netbox_site_id, config_backups, gnmi_mode, gnmi_port, gnmi_credential_ids, poll_nodes
FROM networks;
DROP TABLE networks;
ALTER TABLE new_networks RENAME TO networks;

CREATE TABLE new_devices (
  id INTEGER PRIMARY KEY,
  network_id INTEGER REFERENCES networks (id) ON DELETE SET NULL,
  management_ip TEXT NOT NULL DEFAULT '',
  hostname TEXT NOT NULL DEFAULT '',
  sys_name TEXT NOT NULL DEFAULT '',
  sys_descr TEXT NOT NULL DEFAULT '',
  sys_object_id TEXT NOT NULL DEFAULT '',
  sys_object_name TEXT NOT NULL DEFAULT '',
  sys_location TEXT NOT NULL DEFAULT '',
  sys_contact TEXT NOT NULL DEFAULT '',
  uptime_seconds INTEGER,
  vendor TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  os_version TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  serial TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  site TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'up' CHECK (status IN ('up', 'reachable', 'unreachable')),
  snmp_credential_id INTEGER REFERENCES credentials (id) ON DELETE SET NULL,
  ssh_credential_id INTEGER REFERENCES credentials (id) ON DELETE SET NULL,
  snmp_version TEXT NOT NULL DEFAULT '',
  ssh_host_key TEXT NOT NULL DEFAULT '',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  last_polled_at TEXT NOT NULL,
  last_scan_run_id INTEGER,
  polled_via TEXT NOT NULL DEFAULT 'snmp' CHECK (polled_via IN ('snmp', 'ssh', 'gnmi', 'aws', 'azure', 'gcp',
    'unifi', 'meraki', 'mist', 'aruba_central', 'catalyst_center', 'vcenter', 'proxmox')),
  cloud_resource_id TEXT NOT NULL DEFAULT '',
  cloud_account TEXT NOT NULL DEFAULT '',
  cloud_region TEXT NOT NULL DEFAULT '',
  cloud_details TEXT NOT NULL DEFAULT '{}',
  tcp_answer TEXT NOT NULL DEFAULT '',
  stale_since TEXT,
  gnmi_credential_id INTEGER REFERENCES credentials (id) ON DELETE SET NULL,
  polled_node TEXT NOT NULL DEFAULT '',
  host_key_changed_at TEXT NOT NULL DEFAULT '',
  controller_id TEXT NOT NULL DEFAULT '',
  controller_scope TEXT NOT NULL DEFAULT '',
  controller_site TEXT NOT NULL DEFAULT '',
  base_mac TEXT NOT NULL DEFAULT ''
);
INSERT INTO new_devices (id, network_id, management_ip, hostname, sys_name, sys_descr, sys_object_id, sys_object_name, sys_location, sys_contact, uptime_seconds,
  vendor, platform, os_version, model, serial, role, site, status, snmp_credential_id, ssh_credential_id, snmp_version, ssh_host_key,
  first_seen_at, last_seen_at, last_polled_at, last_scan_run_id, polled_via, cloud_resource_id, cloud_account, cloud_region, cloud_details,
  tcp_answer, stale_since, gnmi_credential_id, polled_node, host_key_changed_at)
SELECT id, network_id, management_ip, hostname, sys_name, sys_descr, sys_object_id, sys_object_name, sys_location, sys_contact, uptime_seconds,
  vendor, platform, os_version, model, serial, role, site, status, snmp_credential_id, ssh_credential_id, snmp_version, ssh_host_key,
  first_seen_at, last_seen_at, last_polled_at, last_scan_run_id, polled_via, cloud_resource_id, cloud_account, cloud_region, cloud_details,
  tcp_answer, stale_since, gnmi_credential_id, polled_node, host_key_changed_at
FROM devices;
DROP TABLE devices;
ALTER TABLE new_devices RENAME TO devices;
CREATE INDEX devices_network ON devices (network_id);
CREATE INDEX devices_sys_name ON devices (sys_name COLLATE NOCASE);
CREATE UNIQUE INDEX devices_management_ip ON devices (management_ip) WHERE polled_via IN ('snmp', 'ssh', 'gnmi');
CREATE UNIQUE INDEX devices_cloud_resource ON devices (cloud_resource_id) WHERE cloud_resource_id <> '';
CREATE INDEX devices_serial ON devices (serial);
CREATE TRIGGER devices_id_high_water AFTER DELETE ON devices
BEGIN
  INSERT INTO id_high_water (name, value) VALUES ('devices', OLD.id)
    ON CONFLICT (name) DO UPDATE SET value = MAX(value, excluded.value);
END;
CREATE INDEX devices_management_address ON devices (management_ip);
CREATE UNIQUE INDEX devices_controller ON devices (controller_id) WHERE controller_id <> '';

CREATE TABLE new_neighbors (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  protocol TEXT NOT NULL CHECK (protocol IN ('cdp', 'lldp')),
  source TEXT NOT NULL CHECK (source IN ('snmp', 'ssh', 'gnmi', 'controller')),
  local_interface TEXT NOT NULL DEFAULT '',
  remote_name TEXT NOT NULL DEFAULT '',
  remote_interface TEXT NOT NULL DEFAULT '',
  remote_platform TEXT NOT NULL DEFAULT '',
  remote_ip TEXT NOT NULL DEFAULT '',
  remote_chassis_id TEXT NOT NULL DEFAULT '',
  remote_capabilities TEXT NOT NULL DEFAULT '',
  remote_ip_source TEXT NOT NULL DEFAULT '',
  remote_controller_id TEXT NOT NULL DEFAULT ''
);
INSERT INTO new_neighbors (id, device_id, protocol, source, local_interface, remote_name, remote_interface, remote_platform, remote_ip, remote_chassis_id,
  remote_capabilities, remote_ip_source)
SELECT id, device_id, protocol, source, local_interface, remote_name, remote_interface, remote_platform, remote_ip, remote_chassis_id,
  remote_capabilities, remote_ip_source
FROM neighbors;
DROP TABLE neighbors;
ALTER TABLE new_neighbors RENAME TO neighbors;
CREATE INDEX neighbors_device ON neighbors (device_id);
`,
  },
  {
    id: 72,
    // Virtual machines on the hosts vCenter and Proxmox VE list (#308), and where a switch learned a host's or a virtual machine's MAC address, trunks included.
    name: "virtual machines",
    sql: `
CREATE TABLE virtual_machines (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  network_id INTEGER REFERENCES networks (id) ON DELETE SET NULL,
  vm_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('vm', 'container')),
  status TEXT NOT NULL DEFAULT '' CHECK (status IN ('up', 'down', '')),
  guest_os TEXT NOT NULL DEFAULT '',
  host_name TEXT NOT NULL DEFAULT ''
);
CREATE INDEX virtual_machines_device ON virtual_machines (device_id);
CREATE INDEX virtual_machines_network ON virtual_machines (network_id);
CREATE TABLE virtual_machine_nics (
  id INTEGER PRIMARY KEY,
  virtual_machine_id INTEGER NOT NULL REFERENCES virtual_machines (id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  mac TEXT NOT NULL,
  ips TEXT NOT NULL DEFAULT '',
  network TEXT NOT NULL DEFAULT '',
  vlan INTEGER NOT NULL DEFAULT 0,
  uplink TEXT NOT NULL DEFAULT ''
);
CREATE INDEX virtual_machine_nics_machine ON virtual_machine_nics (virtual_machine_id);
CREATE INDEX virtual_machine_nics_mac ON virtual_machine_nics (mac);
CREATE TABLE host_sightings (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  interface TEXT NOT NULL,
  mac TEXT NOT NULL
);
CREATE INDEX host_sightings_device ON host_sightings (device_id);
CREATE INDEX host_sightings_mac ON host_sightings (mac);
`,
  },
  {
    id: 73,
    // Devices read again after a trap or a syslog message (#309): which networks ask for it, and the devices of a scan that read only some of
    // them, as a JSON list of ids. Empty: the whole network.
    name: "scans after device messages",
    sql: `
ALTER TABLE networks ADD COLUMN rescan_on_messages INTEGER NOT NULL DEFAULT 0;
ALTER TABLE scan_runs ADD COLUMN only_devices TEXT NOT NULL DEFAULT '';
`,
  },
  {
    id: 74,
    // Azure's national clouds (#330): which one an Azure credential signs in to. Every credential there is signs in to the worldwide one.
    name: "azure clouds",
    sql: `
ALTER TABLE credentials ADD COLUMN azure_cloud TEXT NOT NULL DEFAULT 'public' CHECK (azure_cloud IN ('public', 'usgovernment', 'china'));
`,
  },
  {
    id: 75,
    // QUIC in crypto scans (#332): the versions a UDP port speaks, as a JSON list, and how many such ports a scan found.
    name: "quic endpoints",
    sql: `
ALTER TABLE crypto_endpoints ADD COLUMN quic_versions TEXT NOT NULL DEFAULT '';
ALTER TABLE crypto_scans ADD COLUMN quic_endpoints INTEGER NOT NULL DEFAULT 0;
`,
  },
  {
    id: 76,
    // The IPsec tunnels routers and firewalls list (#334): both ends' addresses and the algorithms in use, never a key or an SPI. up is NULL when
    // the device does not say.
    name: "ipsec tunnels",
    sql: `
CREATE TABLE ipsec_tunnels (
  id INTEGER PRIMARY KEY,
  device_id INTEGER NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('snmp', 'ssh')),
  name TEXT NOT NULL DEFAULT '',
  interface TEXT NOT NULL DEFAULT '',
  local_address TEXT NOT NULL DEFAULT '',
  remote_address TEXT NOT NULL,
  ike_version INTEGER NOT NULL DEFAULT 0 CHECK (ike_version IN (0, 1, 2)),
  ike_encryption TEXT NOT NULL DEFAULT '',
  ike_integrity TEXT NOT NULL DEFAULT '',
  ike_group INTEGER,
  esp_encryption TEXT NOT NULL DEFAULT '',
  esp_integrity TEXT NOT NULL DEFAULT '',
  up INTEGER CHECK (up IN (0, 1))
);
CREATE INDEX ipsec_tunnels_device ON ipsec_tunnels (device_id);
`,
  },
];
