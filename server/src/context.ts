import { httpsGet, httpsSignIn, type ControllerGet, type ControllerSignIn } from "./controllers/http.js";
import { join } from "node:path";
import { AgentInstaller, type InstallerTimings } from "./agent/installer.js";
import { AgentPackage, findRuntime } from "./agent/package.js";
import { ssh2Access, type DeviceAccess } from "./agent/session.js";
import { InstallStore } from "./agent/store.js";
import type { AiApiFactory } from "./ai/api.js";
import { httpAiFactory } from "./ai/http.js";
import { drawnHosts } from "./ai/names.js";
import { AiService } from "./ai/service.js";
import { AttentionService } from "./attention.js";
import { AiStore } from "./ai/store.js";
import { AcceptanceStore } from "./acceptances/store.js";
import { AuditLog } from "./audit.js";
import { AddressingService } from "./devices/subnets.js";
import { OidcService } from "./auth/oidcRoutes.js";
import { OidcStore } from "./auth/oidcStore.js";
import { cryptoChanges } from "./changes/crypto.js";
import { ChangeStore } from "./changes/store.js";
import type { AwsApiFactory } from "./cloud/aws/api.js";
import { awsSdkFactory } from "./cloud/aws/sdk.js";
import type { AzureApiFactory } from "./cloud/azure/api.js";
import { azureSdkFactory } from "./cloud/azure/sdk.js";
import type { GcpApiFactory } from "./cloud/gcp/api.js";
import { gcpSdkFactory } from "./cloud/gcp/sdk.js";
import { ClusterService, type ClusterTimings } from "./cluster/service.js";
import { REPO_ROOT, type AppConfig } from "./config.js";
import { ApiTokenStore } from "./tokens/store.js";
import { WebhookStore } from "./webhooks/store.js";
import { FeedStore } from "./consumers/feeds.js";
import { NetboxStore } from "./consumers/netboxStore.js";
import { ConfigRules } from "./configs/rules.js";
import { ConfigStore } from "./configs/store.js";
import { ConfigTexts } from "./configs/texts.js";
import { ConsumerStore } from "./consumers/store.js";
import { CredentialStore } from "./credentials/store.js";
import { netCryptoProbe, type CryptoProbe } from "./crypto/probe.js";
import { CertificateExpiry } from "./crypto/expiry.js";
import { CryptoScanService } from "./crypto/service.js";
import { PlanStore } from "./crypto/plan.js";
import { CryptoHistory } from "./crypto/history.js";
import { ImportStore } from "./crypto/imports.js";
import { PolicyStore } from "./crypto/policies.js";
import { SnapshotStore } from "./crypto/snapshots.js";
import { CryptoStore } from "./crypto/store.js";
import { deviceCrypto } from "./crypto/findings.js";
import { nowIso, type Database } from "./db/database.js";
import { DeviceStore } from "./devices/store.js";
import { systemResolver, type Resolver } from "./discovery/resolve.js";
import { DiscoveryService } from "./discovery/service.js";
import { netSnmpFactory, type SnmpClientFactory } from "./discovery/snmp.js";
import { ssh2Runner, type SshRunner } from "./discovery/ssh.js";
import { netTcpProbe, type TcpProbe } from "./discovery/tcp.js";
import { grpcGnmiFactory, type GnmiClientFactory } from "./discovery/gnmi.js";
import { Metrics } from "./metrics/metrics.js";
import { MibService } from "./mibs/store.js";
import { errorSummary } from "./http.js";
import { logger } from "./logger.js";
import { NetworkStore } from "./networks/store.js";
import { ScanRunStore } from "./scans/store.js";
import type { SecretBox } from "./security/secretBox.js";
import { SessionStore } from "./security/sessions.js";
import { HttpsService } from "./https/service.js";
import { HttpsStore } from "./https/store.js";
import { DeviceMessages, type MessageTimings } from "./messages/service.js";
import { SettingsStore } from "./settings/store.js";
import { endedDetail, McpSessions } from "./mcp/sessions.js";
import { UserStore } from "./users/store.js";

/** Everything a route needs, built once at start. */
export type AppContext = {
  config: AppConfig;
  db: Database;
  box: SecretBox;
  users: UserStore;
  sessions: SessionStore;
  /** Single sign-on (#135): its settings, and the sign-ins under way with the provider's keys. */
  oidc: OidcStore;
  oidcService: OidcService;
  audit: AuditLog;
  /** Findings an administrator lets stand (#273). */
  acceptances: AcceptanceStore;
  /** Subnets, VLANs, and duplicate addresses in use (#274). */
  addressing: AddressingService;
  /** The MCP server's sessions (#139), in memory. */
  mcp: McpSessions;
  credentials: CredentialStore;
  mibs: MibService;
  networks: NetworkStore;
  scans: ScanRunStore;
  devices: DeviceStore;
  changes: ChangeStore;
  settings: SettingsStore;
  /** HTTPS for the whole application (#218), and the trust store. */
  https: HttpsService;
  consumers: ConsumerStore;
  feeds: FeedStore;
  netbox: NetboxStore;
  /** Configuration backups (#134). */
  configs: ConfigStore;
  configTexts: ConfigTexts;
  configRules: ConfigRules;
  discovery: DiscoveryService;
  /** SNMP traps and syslog as a reason to read a device again (#309). */
  messages: DeviceMessages;
  /** The crypto inventory (#88): what crypto scans found, and the scans. */
  crypto: CryptoStore;
  cryptoScans: CryptoScanService;
  /** What the CBOM is held to (#186), and what the migration plan goes by (#187). */
  cryptoPolicy: PolicyStore;
  cryptoPlan: PlanStore;
  cryptoSnapshots: SnapshotStore;
  cryptoHistory: CryptoHistory;
  cryptoImports: ImportStore;
  /** AI identification of hosts that are not polled (#199): its settings and suggestions, and asking. */
  aiStore: AiStore;
  /** What needs attention, for the dashboard and get_overview (#258). */
  attention: AttentionService;
  ai: AiService;
  /** Tells webhooks when a certificate comes within the expiry warning or expires (#91). */
  certificateExpiry: CertificateExpiry;
  webhooks: WebhookStore;
  tokens: ApiTokenStore;
  metrics: Metrics;
  /** What this installation is among distributed nodes (#162): standalone, the master, or a slave. */
  cluster: ClusterService;
  /** Polling agents on network devices (#204): their file, and installing it on a switch. */
  agentFile: AgentPackage;
  agentInstalls: InstallStore;
  agents: AgentInstaller;
};

export function createContext(
  config: AppConfig,
  db: Database,
  box: SecretBox,
  seams: { snmpFactory?: SnmpClientFactory; sshRunner?: SshRunner; resolver?: Resolver; tcpProbe?: TcpProbe; gnmiFactory?: GnmiClientFactory; cryptoProbe?: CryptoProbe; awsApi?: AwsApiFactory; azureApi?: AzureApiFactory; gcpApi?: GcpApiFactory; controllerGet?: ControllerGet; controllerSignIn?: ControllerSignIn; aiApi?: AiApiFactory; clusterTimings?: ClusterTimings; agentFile?: AgentPackage; deviceAccess?: DeviceAccess; installerTimings?: InstallerTimings; nodeWaitMs?: number; messageTimings?: MessageTimings } = {},
): AppContext {
  const users = new UserStore(db, box);
  const oidc = new OidcStore(db, box);
  const oidcService = new OidcService();
  const sessions = new SessionStore(db, config);
  const audit = new AuditLog(db);
  const mcp = new McpSessions((session, why) => {
    audit.record(null, "mcp.session", session.caller.label, endedDetail(session, why), { id: session.caller.userId, username: session.caller.username });
  });
  const credentials = new CredentialStore(db, box);
  const mibs = new MibService(db);
  mibs.reload();
  const networks = new NetworkStore(db);
  const scans = new ScanRunStore(db);
  const devices = new DeviceStore(db);
  const changes = new ChangeStore(db);
  const settings = new SettingsStore(db);
  const https = new HttpsService({ config, db, store: new HttpsStore(db, box), sessions, settings });
  https.loadTrust();
  const consumers = new ConsumerStore(db, box, networks, devices);
  const webhooks = new WebhookStore(db, box);
  const feeds = new FeedStore(db, box, networks, devices);
  const netbox = new NetboxStore(db, box, networks, devices);
  const configs = new ConfigStore(db, box);
  const tokens = new ApiTokenStore(db, users);
  const metrics = new Metrics();
  consumers.onSyncFinished = (consumer, status) => metrics.syncFinished(consumer.id, consumer.created_at, status);
  // NerdGram links in webhooks (#138): only addresses of connections an administrator set up.
  webhooks.nerdgramLinks = (networkId) => consumers.diagramLinks(networkId);
  webhooks.sampleNerdgramLink = () => consumers.sampleDiagramLink();
  consumers.onSyncFailed = (consumer, failed, consumerId) => {
    for (const result of failed) {
      webhooks.notify({
        network: result.networkId === null ? null : { id: result.networkId, name: result.networkName },
        run: null,
        events: [
          {
            event: "sync.failed",
            text: `${consumer}: ${result.networkName}: ${result.message}`,
            subject: consumer,
            // The diagram that failed, as NerdGram holds it from an earlier send; none for one it never took.
            nerdgram: [consumers.heldDiagramLink(consumerId, result.networkId)].filter((link) => link !== null),
          },
        ],
      });
    }
  };
  // What a cabling or IP plan check found and cleared is history (#256), each in its device's network.
  consumers.onDifferences = (found) => {
    const at = nowIso();
    for (const change of found) changes.record([change], { networkId: change.networkId, source: "check" }, at);
    changes.prune(settings.get().changeRetentionDays);
  };
  // A cabling check found differences the check before did not have (#129): one event each.
  consumers.onCablingDiffers = (consumer, network, map, found) => {
    webhooks.notify({
      network,
      run: null,
      events: found.map((finding) => ({
        event: "cabling.differs" as const,
        text: `${consumer}: ${map}: ${finding.message}`,
        device: {
          id: finding.deviceId,
          name: finding.device,
          address: finding.deviceId === null ? "" : (devices.byId(finding.deviceId)?.management_ip ?? ""),
        },
        subject: finding.interface || finding.port,
        before: finding.cable,
        after: finding.neighbor ? `${finding.neighbor} ${finding.neighborPort}`.trim() : "",
      })),
    });
  };
  // A plan check found differences the check before did not have (#130): one event each.
  consumers.onPlanDiffers = (consumer, network, plan, found) => {
    webhooks.notify({
      network,
      run: null,
      events: found.map((finding) => ({
        event: "ipplan.differs" as const,
        text: `${consumer}: ${plan.name || plan.path}: ${finding.message}`,
        device: {
          id: finding.deviceId,
          name: finding.device,
          address: finding.deviceId === null ? "" : (devices.byId(finding.deviceId)?.management_ip ?? ""),
        },
        subject: finding.address || (finding.vlan === null ? "" : `VLAN ${finding.vlan}`),
      })),
    });
  };
  feeds.nerdgramLinks = (networkId) => consumers.diagramLinks(networkId);
  feeds.onFinished = (feed, status) => metrics.feedFinished(feed.id, feed.created_at, status);
  feeds.onFailed = (feed, network, message) => {
    webhooks.notify({
      network: network.id === null ? null : { id: network.id, name: network.name },
      run: null,
      events: [{ event: "feed.failed", text: `${feed}: ${network.name ? `${network.name}: ` : ""}${message}`, subject: feed }],
    });
  };
  netbox.onFinished = (connection, status) => metrics.netboxFinished(connection.id, connection.created_at, status);
  netbox.onFailed = (connection, source, message) => {
    webhooks.notify({
      network: source,
      run: null,
      events: [{ event: "netbox.failed", text: `${connection.name}: ${source ? `${source.name}: ` : ""}${message}`, subject: connection.name }],
    });
  };
  const discovery = new DiscoveryService({
    networks,
    scans,
    devices,
    changes,
    credentials,
    mibs,
    settings,
    configs,
    snmpFactory: seams.snmpFactory ?? netSnmpFactory,
    sshRunner: seams.sshRunner ?? ssh2Runner,
    resolver: seams.resolver ?? systemResolver,
    tcpProbe: seams.tcpProbe ?? netTcpProbe,
    gnmiFactory: seams.gnmiFactory ?? grpcGnmiFactory,
    cryptoProbe: seams.cryptoProbe ?? netCryptoProbe,
    awsApi: seams.awsApi ?? awsSdkFactory(),
    azureApi: seams.azureApi ?? azureSdkFactory(),
    gcpApi: seams.gcpApi ?? gcpSdkFactory(),
    controllerGet: seams.controllerGet ?? httpsGet,
    controllerSignIn: seams.controllerSignIn ?? httpsSignIn,
    // The cluster is made below; it is asked only once a scan runs.
    pollers: (network) => cluster.pollers(network),
    onStopped: () => cluster.scanStopped(),
    ...(seams.nodeWaitMs === undefined ? {} : { nodeWaitMs: seams.nodeWaitMs }),
    notify: (batch) => void webhooks.notify(batch),
    onScanCounted: (scan) => metrics.scanFinished(scan),
    onScanFinished: (run) => {
      // A scan that failed or was cancelled can have kept backups too.
      configRules.afterScan(run);
      if (run.status !== "completed") return undefined;
      // One device read again (#309) with nothing changed is nothing to send.
      if (run.only_devices && !run.change_count) return undefined;
      feeds.afterScan(run.network_id);
      netbox.afterScan(run.network_id);
      if (!run.only_devices) ai.afterScan(run.network_id, "discovery");
      return consumers.afterScan(run.network_id, run.id);
    },
  });
  const crypto = new CryptoStore(db);
  const acceptances = new AcceptanceStore(db);
  const configTexts = new ConfigTexts(configs);
  const configRules = new ConfigRules({ db, texts: configTexts, acceptances, notify: (batch) => void webhooks.notify(batch), onError: (error) => logger.warn("configuration rules not checked", { error: errorSummary(error) }) });
  consumers.cryptoFacts = (networkIds) => deviceCrypto(db, crypto, networkIds, { expiringDays: settings.get().cryptoExpiryWarningDays, acceptances });
  const cryptoPolicy = new PolicyStore(db);
  const cryptoSnapshots = new SnapshotStore(db);
  const cryptoHistory = new CryptoHistory({ db, version: config.version, crypto, settings, policy: cryptoPolicy, snapshots: cryptoSnapshots, notify: (batch) => webhooks.notify(batch) });
  const certificateExpiry = new CertificateExpiry({ db, settings, notify: (batch) => webhooks.notify(batch) });
  const aiStore = new AiStore(db, box);
  const attention = new AttentionService({ db, crypto, settings, consumers, devices, scans, changes, feeds, netbox, aiStore, acceptances, configRules });
  const ai = new AiService({ db, store: aiStore, crypto, api: seams.aiApi ?? httpAiFactory({ inContainer: config.install === "docker" }), inCharge: () => cluster.active });
  consumers.identified = () => drawnHosts(aiStore, true);
  feeds.identified = () => drawnHosts(aiStore, true);
  const cryptoScans = new CryptoScanService({
    db,
    store: crypto,
    networks,
    settings,
    pollers: (network) => cluster.pollers(network),
    onStopped: () => cluster.scanStopped(),
    ...(seams.nodeWaitMs === undefined ? {} : { nodeWaitMs: seams.nodeWaitMs }),
    onFinished: (scan) => {
      // What it found is history (#256), also when it was cancelled or failed on the way.
      if (scan.compared) {
        try {
          changes.record(cryptoChanges(db, scan.network_id, crypto.scanChanges(scan.id)), { networkId: scan.network_id, cryptoScanId: scan.id, source: "crypto" });
          changes.prune(settings.get().changeRetentionDays);
        } catch (problem) {
          logger.warn("change history not recorded", { cryptoScanId: scan.id, error: errorSummary(problem) });
        }
      }
      if (scan.status !== "completed") return;
      certificateExpiry.check();
      const network = networks.byId(scan.network_id);
      if (network) cryptoHistory.afterScan({ id: network.id, name: network.name });
      ai.afterScan(scan.network_id, "crypto");
    },
  });
  const cluster: ClusterService = new ClusterService({
    config,
    db,
    box,
    audit,
    networks,
    devices,
    here: discovery.here,
    onNodesChanged: () => {
      discovery.nodesChanged();
      cryptoScans.nodesChanged();
    },
    onActive: () => {
      void messages.sync();
      discovery.resumeInterrupted();
      cryptoScans.resumeInterrupted();
      aiStore.closeInterrupted();
      agentInstalls.closeInterrupted();
    },
    onPassive: async () => {
      void messages.sync();
      await Promise.all([discovery.halt(), cryptoScans.halt(), ai.stop(), agents.stop()]);
    },
    onEvent: (event) => void webhooks.notify({ network: null, run: null, events: [event] }),
    // The MIBs are read into memory; everything else is read from the database each time.
    onCopied: (tables) => {
      if (!tables || tables.has("mibs")) mibs.reload();
    },
    busy: () => scans.anyActive() || crypto.anyActive(),
    ...(seams.clusterTimings ? { timings: seams.clusterTimings } : {}),
  });
  const messages: DeviceMessages = new DeviceMessages({
    db,
    settings,
    discovery,
    inCharge: () => cluster.active,
    busy: (networkId) => scans.active(networkId) !== undefined || crypto.activeScan(networkId) !== undefined,
    host: config.messagesHost,
    ...(seams.messageTimings ? { timings: seams.messageTimings } : {}),
  });
  const agentFile = seams.agentFile ?? new AgentPackage({ version: config.version, runtime: config.agentRuntime ?? findRuntime(REPO_ROOT, config.install), app: REPO_ROOT, dist: join(REPO_ROOT, "server", "dist") });
  const agentInstalls = new InstallStore(db);
  const agents: AgentInstaller = new AgentInstaller({ store: agentInstalls, cluster, credentials, devices, audit, file: agentFile, access: seams.deviceAccess ?? ssh2Access, ...(seams.installerTimings ? { timings: seams.installerTimings } : {}) });
  return { config, db, box, users, sessions, oidc, oidcService, audit, acceptances, addressing: new AddressingService(db), mcp, credentials, mibs, networks, scans, devices, changes, settings, https, consumers, feeds, netbox, configs, configTexts, configRules, discovery, messages, crypto, cryptoScans, cryptoPolicy, cryptoPlan: new PlanStore(db), cryptoSnapshots, cryptoHistory, cryptoImports: new ImportStore(db), aiStore, attention, ai, certificateExpiry, webhooks, tokens, metrics, cluster, agentFile, agentInstalls, agents };
}
