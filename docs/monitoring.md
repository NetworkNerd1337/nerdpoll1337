# Monitoring

How to watch NerdPoll itself with Prometheus: its scans, devices, syncs, feeds, crypto findings, and cluster nodes.

[Back to the documentation index](README.md)

NerdPoll serves its numbers at `GET /api/metrics` in the Prometheus text format (version 0.0.4). These all read it, with no exporter or plugin:

- Prometheus
- Grafana Agent and Grafana Alloy
- VictoriaMetrics
- the OpenTelemetry Collector's Prometheus receiver

To monitor your network's devices themselves, Prometheus can also read NerdPoll's list of devices and poll each with snmp_exporter. See [Prometheus](integrations.md#prometheus) in Using NerdPoll with other tools. One viewer token can do both.

## Contents

- [Set up Prometheus](#set-up-prometheus)
- [Check it by hand](#check-it-by-hand)
- [Metrics](#metrics)
  - [NerdPoll and its networks](#nerdpoll-and-its-networks)
  - [Devices and scans](#devices-and-scans)
  - [Cloud reads](#cloud-reads)
  - [NerdGram, NetBox, and feeds](#nerdgram-netbox-and-feeds)
  - [Crypto and the CBOM](#crypto-and-the-cbom)
  - [Cluster](#cluster)
  - [The process](#the-process)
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

   With [HTTPS](https.md) in NerdPoll and a certificate from your own CA, give Prometheus the CA certificate. For one that NerdPoll [generated](https.md#generate-a-certificate), give it that certificate, and again after each renewal:

   ```yaml
       tls_config:
         ca_file: /etc/prometheus/nerdpoll-ca.crt
   ```

   For NerdPoll on the same machine on plain HTTP, use `scheme: http` and `targets: ["127.0.0.1:8790"]`. Send the token only over HTTPS when it crosses a network. See [Remote access](configuration.md#remote-access).

4. Check the file and reload Prometheus:

   ```bash
   promtool check config /etc/prometheus/prometheus.yml
   ```

   ```bash
   sudo systemctl reload prometheus
   ```

5. Open the **Targets** page in Prometheus: the `nerdpoll` job should be `UP`. On **API tokens**, the token's row shows when it was last used.

A token lasts 365 days at most. Before it expires, make a new one, put it in the file, and delete the old one.

A scrape with an expired or deleted token gets `401`, and Prometheus shows the target as down. The [example alerts](#example-alerts) catch that.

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
nerdpoll_build_info{version="1.9.0",commit="",install="docker"} 1
# HELP nerdpoll_network_info Each network and its kind: devices, unifi, meraki, mist, aruba_central, catalyst_center, vcenter, proxmox, aws, azure, or gcp.
# TYPE nerdpoll_network_info gauge
nerdpoll_network_info{network="AWS prod",kind="aws"} 1
nerdpoll_network_info{network="HQ devices",kind="devices"} 1
```

A signed-in user can also open `/api/metrics` in the browser.

## Metrics

Times are in seconds since 1970. A metric about the last scan, sync, or delivery is missing until there has been one.

### NerdPoll and its networks

| Metric | Type | Labels | What it is |
| --- | --- | --- | --- |
| `nerdpoll_build_info` | gauge | `version`, `commit`, `install` | Always 1. The running version, its git commit (empty when not set at build time), and `docker` or `node`. |
| `nerdpoll_https_enabled` | gauge | | 1 while NerdPoll takes [HTTPS](https.md) only, 0 on plain HTTP. |
| `nerdpoll_https_certificate_expiry_timestamp_seconds` | gauge | `fingerprint`, `subject` | When NerdPoll's own certificate expires. Missing without one. |
| `nerdpoll_network_info` | gauge | `network`, `kind` | Always 1, one per network. `kind` is `devices`, `unifi`, `meraki`, `mist`, `aruba_central`, `catalyst_center`, `vcenter`, `proxmox`, `aws`, `azure`, or `gcp`. Join on `network` to split other metrics by kind. |

### Devices and scans

| Metric | Type | Labels | What it is |
| --- | --- | --- | --- |
| `nerdpoll_devices` | gauge | `network`, `status` | Devices in the inventory, by `status`: `up`, `reachable` (answers TCP on a management port only), or `unreachable`. Cloud resources count as devices. |
| `nerdpoll_devices_stale` | gauge | `network` | Devices marked stale: no answer for longer than the network's **Stale after**. See [Stale devices](discovery.md#stale-devices). |
| `nerdpoll_scans` | gauge | `status` | Scans `queued` or `running` now. |
| `nerdpoll_scans_total` | counter | `network`, `status` | Scans that finished, by `completed`, `failed`, or `cancelled`. A scan cancelled while it waited in the queue counts as `cancelled`. |
| `nerdpoll_scan_duration_seconds` | histogram | `network` | How long scans ran, in buckets of 1, 5, 15, 30, 60, 120, 300, 600, 1800, and 3600 seconds. A scan cancelled before it started is not in it. |
| `nerdpoll_last_scan_success` | gauge | `network` | 1 if the network's last scan completed, 0 if it failed. Cancelled scans are skipped. |
| `nerdpoll_last_successful_scan_timestamp_seconds` | gauge | `network` | When the network's last completed scan finished. |
| `nerdpoll_last_scan_duration_seconds` | gauge | `network` | How long the network's last completed scan ran. |
| `nerdpoll_device_messages_listening` | gauge | `protocol` | 1 if NerdPoll listens for SNMP traps (`trap`) or `syslog`, 0 if the port could not be opened. Absent while [device messages](discovery.md#device-messages) are off. |
| `nerdpoll_device_messages_total` | counter | `protocol`, `result` | Traps and syslog messages received: `rescan` (about a change), `ignored` (about something else), `unknown` (from no device's address), or `dropped` (more than 1,000 a second). |
| `nerdpoll_device_message_scans_total` | counter | | Scans of single devices that messages started. The other scan metrics leave them out. |

### Cloud reads

These count [controllers](controllers.md) and [virtualization products](virtualization.md) too. `provider` is `unifi`, `meraki`, `mist`, `aruba_central`, `catalyst_center`, `vcenter`, `proxmox`, `aws`, `azure`, or `gcp`.

| Metric | Type | Labels | What it is |
| --- | --- | --- | --- |
| `nerdpoll_cloud_collection_errors_total` | counter | `network`, `provider` | Cloud and controller scans that failed, or that could not read a region, subscription, project, site, organization, datacenter, or node. The same scans send the `cloud.failing` [webhook event](webhooks.md#events). |
| `nerdpoll_cloud_scopes_unread` | gauge | `network`, `provider` | Regions, subscriptions, or projects the network's last cloud scan could not read. Missing until a cloud scan runs after NerdPoll starts. |

### NerdGram, NetBox, and feeds

Syncs and deliveries count whether they came after a scan or from **Sync now** or **Send now**.

| Metric | Type | Labels | What it is |
| --- | --- | --- | --- |
| `nerdpoll_consumer_syncs_total` | counter | `consumer`, `result` | Syncs to each NerdGram connection, by [result](#results-of-syncs-and-deliveries). |
| `nerdpoll_consumer_last_sync_success` | gauge | `consumer` | 1 if the connection's last sync sent every network, 0 if any failed. |
| `nerdpoll_consumer_last_sync_timestamp_seconds` | gauge | `consumer` | When the connection last synced. |
| `nerdpoll_netbox_syncs_total` | counter | `connection`, `result` | Syncs to each [NetBox connection](integrations.md#netbox), by [result](#results-of-syncs-and-deliveries). Dry runs are not counted. |
| `nerdpoll_netbox_last_sync_success` | gauge | `connection` | 1 if the connection's last sync wrote everything, 0 if NetBox refused objects or the sync could not run. |
| `nerdpoll_netbox_last_sync_timestamp_seconds` | gauge | `connection` | When the connection last synced. |
| `nerdpoll_feed_deliveries_total` | counter | `feed`, `result` | Deliveries to each [HTTP feed](integrations.md#push-the-topology-after-each-scan) that ended, by [result](#results-of-syncs-and-deliveries). One still retrying, a replaced one, and a test are not counted. |
| `nerdpoll_feed_last_delivery_success` | gauge | `feed` | 1 if the feed's last delivery that ended was delivered, 0 if it failed. Tests are skipped. |
| `nerdpoll_feed_last_delivery_timestamp_seconds` | gauge | `feed` | When the feed's last delivery that ended was delivered or gave up. |

#### Results of syncs and deliveries

| `result` | NerdGram | NetBox | Feed |
| --- | --- | --- | --- |
| `ok` | Every network was sent, or skipped because there was nothing to send. | Everything was written. | |
| `partial` | Some networks failed. | NetBox refused some objects. | |
| `delivered` | | | Your app took it. |
| `failed` | Every network failed. | The sync could not run: NetBox out of reach, or a refused or missing token. | It failed at once, or after its last retry. |

### Crypto and the CBOM

| Metric | Type | Labels | What it is |
| --- | --- | --- | --- |
| `nerdpoll_crypto_certificate_expiry_timestamp_seconds` | gauge | `network`, `endpoint`, `chain_position`, `fingerprint`, `subject` | When each certificate each endpoint sends expires, from the last [crypto scan](crypto.md). See [Certificate labels](#certificate-labels). |
| `nerdpoll_crypto_findings` | gauge | `network`, `severity` | [Crypto findings](crypto.md#findings-and-post-quantum-readiness) now, without [accepted](crypto.md#accept-a-finding) ones, by `critical`, `high`, `medium`, or `low`: the same counts as the Findings tab. Every network of devices has all four. |
| `nerdpoll_cbom_assets` | gauge | `network`, `quantum` | Assets in the network's [CBOM](cbom.md) at its last snapshot, by [quantum status](cbom.md#quantum-status): `weak`, `vulnerable`, `partly`, `safe`, or `unknown`. |
| `nerdpoll_cbom_endpoints` | gauge | `network` | Endpoints with TLS, SSH, or IKE at that snapshot. |
| `nerdpoll_cbom_post_quantum_endpoints` | gauge | `network` | Those that take post-quantum key exchange. Divide by the endpoints for the progress of the migration. |
| `nerdpoll_cbom_policy_endpoints` | gauge | `network`, `policy`, `state` | Endpoints by how they stood against each [policy](cbom.md#policies) (`nist`, `cnsa`, and `own` once it has rules): `meets`, `partly` (once something is turned off), or `fails`. |
| `nerdpoll_cbom_snapshot_timestamp_seconds` | gauge | `network` | When that snapshot was taken. |

#### Certificate labels

- `endpoint` is `address:port`, with `/udp` after it for DTLS and QUIC, such as `192.0.2.254:4433/udp`.
- `chain_position` is `0` for the server's own certificate, `1` for its issuer, and so on.
- `fingerprint` is the SHA-256 fingerprint.

See [Certificate expiry alerts](crypto.md#certificate-expiry-alerts-and-metrics).

### Cluster

See [In a cluster](#in-a-cluster) for which nodes to scrape.

| Metric | Type | Labels | What it is |
| --- | --- | --- | --- |
| `nerdpoll_active` | gauge | | 1 on a NerdPoll that is in charge: one on its own, or the master of a [cluster](distributed.md). 0 on an HA master and on a slave. |
| `nerdpoll_cluster_info` | gauge | `cluster`, `node`, `role` | Always 1, in a cluster only. This node's name and its role: `master`, `ha_master`, or `slave`. |
| `nerdpoll_cluster_node_online` | gauge | `node`, `role` | On the master: 1 for each node that answers and runs the master's version, 0 for one that does not. |
| `nerdpoll_cluster_node_reads` | gauge | `node` | On the master: the reads each node has under way. |
| `nerdpoll_cluster_node_reads_total` | counter | `node` | On the master: the reads each node finished. Its rate shows how the work is shared. |
| `nerdpoll_cluster_copy_in_step` | gauge | | On both masters, with an HA master: 1 if its copy is up to date, 0 if not. |
| `nerdpoll_cluster_copy_behind_seconds` | gauge | | On both masters: how old the oldest change is that the copy does not have. Missing when it is not known. |
| `nerdpoll_cluster_master_reachable` | gauge | | On an HA master and a slave: 1 if the master answers this node, 0 if not. |

### The process

| Metric | Type | Labels | What it is |
| --- | --- | --- | --- |
| `process_start_time_seconds` | gauge | | When NerdPoll started. |
| `process_resident_memory_bytes` | gauge | | Memory NerdPoll holds. |
| `process_cpu_seconds_total` | counter | | CPU time NerdPoll has used. |

### Counters and restarts

- **Counters** (`_total` and the histogram) count from when NerdPoll started, so they go back to zero at a restart. Prometheus's `rate()` and `increase()` allow for that.
- **`nerdpoll_cloud_scopes_unread`** also starts empty at a restart, and fills in as cloud scans run.
- **Gauges about your data** are read from the database at each scrape, so they hold across restarts. Examples are device counts, and the last scan, sync, and delivery.

### In a cluster

Scrape both masters of a [cluster](distributed.md), as two targets of the same job. A lost master cannot report itself, and after a takeover the numbers go on at the other.

- **Data:** the HA master holds a copy of the master's database, so both give the same devices, scans, and certificates. Take them from the one in charge: `nerdpoll_devices and on (instance) (nerdpoll_active == 1)`.
- **Counters** count only what their own node did, so they start from zero on the new master.
- **Token:** the master's API tokens work on the HA master too, so one token file serves both.
- **Slaves:** no need to scrape them. A slave has its own accounts and tokens and holds no inventory, and the master reports whether it is online.

### Labels

| Label | The name of |
| --- | --- |
| `network` | the network |
| `consumer` | the NerdGram connection |
| `connection` | the NetBox connection |
| `feed` | the HTTP feed |

- **Renames:** the series carry on under the new name, with their counts.
- **Deletions:** a deleted network, connection, or feed drops out at the next scrape. A deleted network's devices are kept, and `nerdpoll_devices` counts them with an empty `network` label.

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
      - alert: NerdPollOwnCertificateExpiring
        expr: nerdpoll_https_certificate_expiry_timestamp_seconds - time() < 14 * 86400
        annotations:
          summary: "NerdPoll's own certificate {{ $labels.subject }} expires within two weeks. Renew or replace it under Settings & outputs, HTTPS."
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

To get a message when something happens, rather than a number to graph, use NerdPoll's own [webhooks](webhooks.md). They tell Slack, Teams, or your system the same events, with the device names.

## Security

- **Sign-in:** `/api/metrics` needs a sign-in or an API token.
- **What it holds:** network, connection, and feed names, node names, device counts, and the version. Once crypto scans have run, also the address, port, subject, and fingerprint of each certificate. Any viewer can see the certificates on Crypto inventory.
- **What it never holds:** a credential, a private key, or a token.
- **Token role:** give Prometheus a **Viewer** token. It cannot change anything, start a scan, or reach users and tokens.
- **Audit log:** a scrape is not written to the [audit log](users.md#audit-log), like other reads except exports. The token's row on **API tokens** shows when and from which address it was last used, and how many calls it has made.
- **Token file:** keep it readable only by Prometheus, and send the token over HTTPS when it leaves the machine.

## See also

- [Prometheus targets for your devices](integrations.md#prometheus)
- [HTTP API](api.md)
- [Webhooks](webhooks.md)
- [Configuration](configuration.md)
- [Security](security.md)
- [Troubleshooting](troubleshooting.md)
