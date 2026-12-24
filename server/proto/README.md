# Vendored protocol files

`gnmi/gnmi.proto` and `gnmi_ext/gnmi_ext.proto` are OpenConfig's gNMI service definition, copied unchanged from [github.com/openconfig/gnmi](https://github.com/openconfig/gnmi) (`proto/gnmi/` and `proto/gnmi_ext/` on `master`, 2026-12-24) under the Apache License 2.0 in [LICENSE](LICENSE). NerdPoll's gNMI client (`server/src/discovery/gnmi.ts`, issue #155) reads devices with them.

| File | SHA-256 |
| --- | --- |
| `gnmi/gnmi.proto` | `45abf90bfee289544e2430c8ce1b5b10e4f851736a508ddba54d3cf12e82f7b7` |
| `gnmi_ext/gnmi_ext.proto` | `b0e96bd0c540cf249512783ee5abeb3f0d05805115f18c7d714ac90316981e2e` |

The server does not read these files at run time: `server/src/discovery/gnmiProto.ts` holds the same text, so the built app needs nothing beside `dist/`. `server/test/gnmi.test.ts` fails if the two differ. To update them, copy the new files here, then run:

```bash
node scripts/embed-gnmi-proto.mjs
```

The client uses only the `Capabilities` and `Get` calls; it has no `Set`, whatever the file defines.
