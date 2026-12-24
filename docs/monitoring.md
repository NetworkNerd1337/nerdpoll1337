# Monitoring

How to watch NerdPoll itself with Prometheus: scans that fail or stop running, devices that stop answering, NerdGram and NetBox syncs that fail, feed deliveries that give up, and cloud accounts that cannot be read.

[Back to the documentation index](README.md)

NerdPoll serves its numbers at `GET /api/metrics` in the Prometheus text format (version 0.0.4). Prometheus, Grafana Agent, Grafana Alloy, VictoriaMetrics, and the OpenTelemetry Collector's Prometheus receiver all read it. NerdPoll writes the format itself and needs no exporter or plugin.

To monitor your network's devices themselves, Prometheus can also read the list of devices NerdPoll found and poll each with snmp_exporter. See [Prometheus](integrations.md#prometheus) in Using NerdPoll with other tools. One viewer token can do both.

## Contents

- [Set up Prometheus](#set-up-prometheus)
- [Check it by hand](#check-it-by-hand)
- [Metrics](#metrics)
  - [Counters and restarts](#counters-and-restarts)
  - [In a cluster](#in-a-cluster)
  - [Labels](#labels)
- [Example alerts](#example-alerts)
- [Security](#security)
- [See also](#see-also)

## Set up Prometheus

1. As an administrator with two-factor sign-in on, open **API tokens** and choose **Create token**. Name it `Prometheus`, give it the **Viewer** role, and pick how long it lasts. A viewer token can read and change nothing. See [API tokens](api.md#api-tokens).
2. Copy the token into a file only Prometheus can read, such as `/etc/prometheus/nerdpoll-token`:

   ```bash
   sudo install -m 0600 -o prometheus -g prometheus /dev/null /etc/prometheus/nerdpoll-token
   ```

   ```bash
   sudoedit /etc/prometheus/nerdpoll-token
   ```

3. Add a scrape job to `prometheus.yml`. Use the address you open NerdPoll at:

   ```yaml
   scrape_configs:
     - job_name: nerdpoll
       scheme: https
       metrics_path: /api/metrics
       scrape_interval: 60s
       authorization:
         type: Bearer
         credentials_file: /etc/prometheus/nerdpoll-token
       static_configs:
         - targets: ["nerdpoll.example.com"]
   ```

   For NerdPoll on the same machine without a reverse proxy, use `scheme: http` and `targets: ["127.0.0.1:8790"]`. Send the token only over HTTPS when it crosses a network. See [Remote access](configuration.md#remote-access).

4. Check the file and reload Prometheus:

   ```bash
   promtool check config /etc/prometheus/prometheus.yml
   ```

   ```bash
   sudo systemctl reload prometheus
   ```

5. Open the **Targets** page in Prometheus: the `nerdpoll` job should be `UP`. On **API tokens**, the token's row shows when it was last used.

A token expires: the longest a token lasts is 365 days. Before then, make a new one, put it in the file, and delete the old one. A scrape with an expired or deleted token gets `401`, and Prometheus shows the target as down. The [example alerts](#example-alerts) catch that.

## Check it by hand

With the token in a shell variable, read without echoing it:

```bash
read -rsp "Token: " NERDPOLL_TOKEN && export NERDPOLL_TOKEN
```

```bash
curl -fsS -H "Authorization: Bearer $NERDPOLL_TOKEN" http://127.0.0.1:8790/api/metrics
```

The first lines look like this:

```text
# HELP nerdpoll_build_info The running NerdPoll's version, git commit, and install type.
# TYPE nerdpoll_build_info gauge
nerdpoll_build_info{version="1.0.5",commit="",install="docker"} 1
# HELP nerdpoll_network_info Each network and its kind: devices, aws, azure, or gcp.
# TYPE nerdpoll_network_info gauge
nerdpoll_network_info{network="AWS prod",kind="aws"} 1
nerdpoll_network_info{network="HQ devices",kind="devices"} 1
```

A signed-in user can also open `/api/metrics` in the browser.

## Metrics

| Metric | Type | Labels | What it is |
| --- | --- | --- | --- |
| `nerdpoll_build_info` | gauge | `version`, `commit`, `install` | Always 1. The running version, its git commit (empty when not set at build time), and `docker` or `node`. |
| `nerdpoll_network_info` | gauge | `network`, `kind` | Always 1, one per network. `kind` is `devices`, `aws`, `azure`, or `gcp`. Join on `network` to split other metrics by kind. |
| `nerdpoll_devices` | gauge | `network`, `status` | Devices in the inventory, by `status`: `up`, `reachable` (answers TCP on a management port only), or `unreachable`. Cloud resources count as devices. |
| `nerdpoll_devices_stale` | gauge | `network` | Devices marked stale: no answer for longer than the network's **Stale after**. See [Stale devices](discovery.md#stale-devices). |
| `nerdpoll_scans` | gauge | `status` | Scans `queued` or `running` now. |
| `nerdpoll_scans_total` | counter | `network`, `status` | Scans that finished, by `completed`, `failed`, or `cancelled`. A scan cancelled while it waited in the queue counts as `cancelled`. |
| `nerdpoll_scan_duration_seconds` | histogram | `network` | How long scans ran, in buckets of 1, 5, 15, 30, 60, 120, 300, 600, 1800, and 3600 seconds. A scan cancelled before it started is not in it. |
| `nerdpoll_last_scan_success` | gauge | `network` | 1 if the network's last scan that completed or failed completed; 0 if it failed. Cancelled scans are skipped. Not there before the first scan. |
| `nerdpoll_last_successful_scan_timestamp_seconds` | gauge | `network` | When the network's last completed scan finished, in seconds since 1970. |
| `nerdpoll_last_scan_duration_seconds` | gauge | `network` | How long the network's last completed scan ran. |
| `nerdpoll_cloud_collection_errors_total` | counter | `network`, `provider` | Cloud scans that failed, or that could not read a region, subscription, or project. The same scans send the `cloud.failing` [webhook event](webhooks.md#events). `provider` is `aws`, `azure`, or `gcp`. |
| `nerdpoll_cloud_scopes_unread` | gauge | `network`, `provider` | Regions, subscriptions, or projects the network's last cloud scan could not read. Not there until a cloud scan runs after NerdPoll starts. |
| `nerdpoll_consumer_syncs_total` | counter | `consumer`, `result` | Syncs to each NerdGram connection, after a scan or from **Sync now**, by `ok` (every network was sent, or skipped because it has no devices), `partial` (some networks failed), or `failed` (every network failed). |
| `nerdpoll_consumer_last_sync_success` | gauge | `consumer` | 1 if the connection's last sync sent every network, 0 if any failed. Not there before the first sync. |
| `nerdpoll_consumer_last_sync_timestamp_seconds` | gauge | `consumer` | When the connection last synced, in seconds since 1970. |
| `nerdpoll_netbox_syncs_total` | counter | `connection`, `result` | Syncs to each [NetBox connection](integrations.md#netbox), after a scan or from **Sync now**, by `ok` (everything written), `partial` (NetBox refused some objects), or `failed` (the sync could not run: NetBox out of reach, a refused or missing token). Dry runs are not counted. |
| `nerdpoll_netbox_last_sync_success` | gauge | `connection` | 1 if the connection's last sync wrote everything, 0 if NetBox refused objects or the sync could not run. Not there before the first sync. |
| `nerdpoll_netbox_last_sync_timestamp_seconds` | gauge | `connection` | When the connection last synced, in seconds since 1970. |
| `nerdpoll_feed_deliveries_total` | counter | `feed`, `result` | Deliveries to each [HTTP feed](integrations.md#push-the-topology-after-each-scan) that ended, after a scan or from **Send now**, by `delivered` or `failed` (after its last retry, or at once). A delivery still retrying, a replaced one, and a test are not counted. |
| `nerdpoll_feed_last_delivery_success` | gauge | `feed` | 1 if the feed's last delivery that ended was delivered, 0 if it failed. Tests are skipped. Not there before the first. |
| `nerdpoll_feed_last_delivery_timestamp_seconds` | gauge | `feed` | When the feed's last delivery that ended was delivered or gave up, in seconds since 1970. |
| `nerdpoll_crypto_certificate_expiry_timestamp_seconds` | gauge | `network`, `endpoint`, `chain_position`, `fingerprint`, `subject` | When each certificate each endpoint sends expires, in seconds since 1970, from the last [crypto scan](crypto.md). `endpoint` is `address:port`, with `/udp` after it for DTLS (such as `192.0.2.254:4433/udp`); `chain_position` is `0` for the server's own certificate, `1` for its issuer, and so on; `fingerprint` is the SHA-256 fingerprint. See [Certificate expiry alerts](crypto.md#certificate-expiry-alerts-and-metrics). |
| `nerdpoll_crypto_findings` | gauge | `network`, `severity` | [Crypto findings](crypto.md#findings-and-post-quantum-readiness) now, by `critical`, `high`, `medium`, or `low`: the same counts as the Findings tab. Every network of devices has all four. |
| `nerdpoll_cbom_assets` | gauge | `network`, `quantum` | Assets in the network's [CBOM](cbom.md) at its last snapshot, by [quantum status](cbom.md#quantum-status): `weak`, `vulnerable`, `partly`, `safe`, or `unknown`. |
| `nerdpoll_cbom_endpoints` | gauge | `network` | Endpoints with TLS, SSH, or IKE at that snapshot. |
| `nerdpoll_cbom_post_quantum_endpoints` | gauge | `network` | Those that take post-quantum key exchange. Divide by the endpoints for the progress of the migration. |
| `nerdpoll_cbom_policy_endpoints` | gauge | `network`, `policy`, `state` | Endpoints by how they stood against each [policy](cbom.md#policies) (`nist`, `cnsa`, and `own` once it has rules): `meets`, `partly` (once something is turned off), or `fails`. |
| `nerdpoll_cbom_snapshot_timestamp_seconds` | gauge | `network` | When that snapshot was taken, in seconds since 1970. |
| `nerdpoll_active` | gauge | | 1 on a NerdPoll that is in charge: one on its own, or the master of a [cluster](distributed.md). 0 on an HA master and on a slave. |
| `nerdpoll_cluster_info` | gauge | `cluster`, `node`, `role` | Always 1, in a cluster only. This node's name and its role: `master`, `ha_master`, or `slave`. |
| `nerdpoll_cluster_node_online` | gauge | `node`, `role` | On the master: 1 for each node that answers and runs the master's version, 0 for one that does not. |
| `nerdpoll_cluster_node_reads` | gauge | `node` | On the master: the reads each node has under way. |
| `nerdpoll_cluster_node_reads_total` | counter | `node` | On the master: the reads each node finished. Its rate shows how the work is shared. |
| `nerdpoll_cluster_copy_in_step` | gauge | | On both masters, with an HA master: 1 if its copy is up to date, 0 if not. |
| `nerdpoll_cluster_copy_behind_seconds` | gauge | | On both masters: how old the oldest change is that the copy does not have. Not there when it is not known. |
| `nerdpoll_cluster_master_reachable` | gauge | | On an HA master and a slave: 1 if the master answers this node, 0 if not. |
| `process_start_time_seconds` | gauge | | When NerdPoll started, in seconds since 1970. |
| `process_resident_memory_bytes` | gauge | | Memory NerdPoll holds. |
| `process_cpu_seconds_total` | counter | | CPU time NerdPoll has used. |

### Counters and restarts

The counters (`_total` and the histogram) count from when NerdPoll started, so they go back to zero at a restart. Prometheus's `rate()` and `increase()` allow for that. `nerdpoll_cloud_scopes_unread` also starts empty at a restart and fills in as cloud scans run.

The other gauges are read from the database at each scrape, so they hold across restarts: device counts, the last scan of each network, the last sync of each connection, and the last delivery of each feed.

### In a cluster

Scrape both masters of a [cluster](distributed.md), as two targets of the same job. The one that is lost cannot report itself, and after a takeover the numbers go on at the other.

- The HA master holds a copy of the master's database, so both give the same devices, scans, and certificates. Take them from the one in charge: `nerdpoll_devices and on (instance) (nerdpoll_active == 1)`.
- The counters count only what their own node did, so they start from zero on the new master.
- The master's API tokens work on the HA master too: one token file serves both.
- A slave has its own accounts and tokens, and holds no inventory. The master reports whether it is online, so there is no need to scrape it.

### Labels

- `network` is the network's name, `consumer` is the NerdGram connection's name, and `feed` is the HTTP feed's name, as they show in the app. Rename one and its series carry on under the new name, with their counts.
- A deleted network, connection, or feed drops out at the next scrape.
- When a network is deleted its devices are kept, and `nerdpoll_devices` counts them with an empty `network` label.

## Example alerts

A rules file to start from. Change the times to suit your schedules:

```yaml
groups:
  - name: nerdpoll
    rules:
      - alert: NerdPollDown
        expr: up{job="nerdpoll"} == 0
        for: 5m
        annotations:
          summary: "Prometheus cannot read NerdPoll's metrics: it is down, or the API token expired or was deleted."
      - alert: NerdPollScanFailing
        expr: nerdpoll_last_scan_success == 0
        annotations:
          summary: "The last scan of {{ $labels.network }} failed. See its log on the Scans page."
      - alert: NerdPollScanOverdue
        expr: time() - nerdpoll_last_successful_scan_timestamp_seconds > 2 * 86400
        annotations:
          summary: "No scan of {{ $labels.network }} has completed for two days."
      - alert: NerdPollCloudReadFailing
        expr: nerdpoll_cloud_scopes_unread > 0
        annotations:
          summary: "{{ $labels.network }} could not read {{ $value }} of its {{ $labels.provider }} scopes."
      - alert: NerdPollSyncFailing
        expr: nerdpoll_consumer_last_sync_success == 0
        annotations:
          summary: "The last sync to {{ $labels.consumer }} did not send every network."
      - alert: NerdPollNetboxSyncFailing
        expr: nerdpoll_netbox_last_sync_success == 0
        annotations:
          summary: "The last sync to the NetBox connection {{ $labels.connection }} did not write everything. See its card on Settings & outputs."
      - alert: NerdPollCertificateExpiring
        expr: nerdpoll_crypto_certificate_expiry_timestamp_seconds{chain_position="0"} - time() < 14 * 86400
        annotations:
          summary: "The certificate {{ $labels.subject }} on {{ $labels.endpoint }} expires within two weeks."
      - alert: NerdPollCryptoCritical
        expr: nerdpoll_crypto_findings{severity="critical"} > 0
        annotations:
          summary: "{{ $labels.network }} has {{ $value }} critical crypto findings. See Crypto inventory."
      - alert: NerdPollCryptoPolicy
        expr: nerdpoll_cbom_policy_endpoints{policy="own",state="fails"} > 0
        annotations:
          summary: "{{ $value }} endpoints in {{ $labels.network }} cannot meet your crypto policy. See CBOM, Policies."
      - alert: NerdPollDevicesUnreachable
        expr: nerdpoll_devices{status="unreachable"} > 0
        for: 1h
        annotations:
          summary: "{{ $value }} devices in {{ $labels.network }} do not answer."
      # In a cluster. Without one, these never fire.
      - alert: NerdPollNodeOffline
        expr: nerdpoll_cluster_node_online == 0
        for: 5m
        annotations:
          summary: "The node {{ $labels.node }} is offline, or runs another version than the master."
      - alert: NerdPollNoStandby
        expr: nerdpoll_cluster_copy_in_step == 0
        for: 10m
        annotations:
          summary: "The HA master's copy is not up to date, so a takeover would lose data."
      - alert: NerdPollMasterGone
        expr: nerdpoll_cluster_master_reachable == 0
        for: 2m
        annotations:
          summary: "{{ $labels.instance }} does not reach its master, and has not taken over."
      - alert: NerdPollTwoMasters
        expr: count by (job) (nerdpoll_active == 1) > 1
        for: 2m
        annotations:
          summary: "More than one NerdPoll of {{ $labels.job }} is in charge. If they are one cluster, the network between them is split."
```

Check it with:

```bash
promtool check rules nerdpoll-rules.yml
```

For a message when something happens, rather than a number to graph, NerdPoll's own [webhooks](webhooks.md) tell Slack, Teams, or your system the same events, with the device names.

## Security

- `/api/metrics` needs a sign-in or an API token. It holds network and NerdGram connection names, device counts, the version, and, once crypto scans have run, the address, port, name, and fingerprint of each certificate endpoints send: what any viewer can see on Crypto inventory. It holds no credential, private key, or token.
- Give Prometheus a **Viewer** token. It cannot change anything, start a scan, or reach users and tokens.
- A read is not written to the [audit log](users.md#audit-log): reads are not, except exports. The token's row on **API tokens** shows when it was last used, from which address, and how many calls it has made.
- Keep the token file readable only by Prometheus, and send it over HTTPS when it leaves the machine.

## See also

- [Prometheus targets for your devices](integrations.md#prometheus)
- [HTTP API](api.md)
- [Webhooks](webhooks.md)
- [Configuration](configuration.md)
- [Security](security.md)
- [Troubleshooting](troubleshooting.md)
