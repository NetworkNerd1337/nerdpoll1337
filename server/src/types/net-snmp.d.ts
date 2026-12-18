// The parts of net-snmp that NerdPoll uses. net-snmp ships no type declarations,
// and adding @types packages needs approval, so this file declares them by hand.
declare module "net-snmp" {
  import type { EventEmitter } from "node:events";

  export type Varbind = { oid: string; type: number; value: unknown };

  export interface Session extends EventEmitter {
    get(oids: string[], callback: (error: unknown, varbinds: Varbind[]) => void): void;
    /** Non-repeater varbinds come first and flat; each repeater's rows come as one nested array. */
    getBulk(oids: string[], nonRepeaters: number, maxRepetitions: number, callback: (error: unknown, varbinds: (Varbind | Varbind[])[]) => void): void;
    close(): void;
  }

  export type SessionOptions = {
    port?: number;
    retries?: number;
    timeout?: number;
    transport?: "udp4" | "udp6";
    idBitsSize?: 16 | 32;
    backoff?: number;
    version?: number;
    context?: string;
  };

  export type V3User = {
    name: string;
    level: number;
    authProtocol?: number;
    authKey?: string;
    privProtocol?: number;
    privKey?: string;
  };

  export interface ModuleStore {
    loadFromFile(path: string): void;
    getModuleNames(includeBase?: boolean): string[];
    getModule(name: string): unknown;
    translate(name: string, format: string): unknown;
  }

  const snmp: {
    Version2c: number;
    Version3: number;
    AuthProtocols: Record<"md5" | "sha" | "sha224" | "sha256" | "sha384" | "sha512", number>;
    PrivProtocols: Record<"des" | "aes" | "aes256b" | "aes256r", number>;
    SecurityLevel: Record<"noAuthNoPriv" | "authNoPriv" | "authPriv", number>;
    ObjectType: Record<string, number> & { Counter64: number };
    OidFormat: { oid: string; path: string; module: string };
    isVarbindError(varbind: Varbind): boolean;
    createSession(target: string, community: string, options?: SessionOptions): Session;
    createV3Session(target: string, user: V3User, options?: SessionOptions): Session;
    createModuleStore(): ModuleStore;
  };
  export default snmp;
}
