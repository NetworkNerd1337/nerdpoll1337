// Ports for the lab the suite starts. Not the lab's defaults (8795, 8796), so a
// lab you run by hand does not clash with the suite.
export const LAB_PORT = 8797;
export const LAB_NERDGRAM_PORT = 8798;
export const BASE_URL = `http://127.0.0.1:${LAB_PORT}`;
// A NerdPoll of a test file's own (ownServer.ts), for the rows that stop,
// rotate, back up, or restore it, so the lab never changes underneath them.
export const OWN_PORT = 8799;
// The other nodes of a cluster (98-cluster.spec.ts), and the masters' cluster ports.
export const NODE_PORT = 8800;
export const CLUSTER_PORT = 8801;
// The SNMP agent on loopback that the cluster's nodes poll (98-cluster.spec.ts).
export const AGENT_PORT = 8802;
// The HA master of a cluster, and its cluster port (98-cluster-ha.spec.ts).
export const HA_PORT = 8803;
export const HA_CLUSTER_PORT = 8804;
// The synthetic switch that a polling agent is installed on (98-cluster-agents.spec.ts).
export const SWITCH_PORT = 8805;
// A NerdPoll that turns HTTPS on and off (77-https.spec.ts).
export const HTTPS_PORT = 8806;
