# Gyert · native Signal compatibility tests

The experimental adapter uses the official libsignal native Node binding. Run on a disposable device with synthetic input only.

```sh
npm ci --ignore-scripts
npm audit
npm test
```

EphemeralDevice is volatile. localDevice in local.js uses Node 24 SQLite with an AES-256-GCM encrypted snapshot per device. The native shell must supply a persistent, independently protected 32-byte secret KeyObject. The database stores the public device address and revision in clear. Pass create only for explicit device enrollment. Await each operation including pinVerifiedDevice. A stale writer fails before returning its result. Do not retry sends blindly or restore old copies of live state.

This prototype does not prevent restoration of an older database, integrate an OS key store, persist a delivery queue or retain readable message history. Tests use synthetic inputs only.
The caller supplies verified identity keys independently of the prekey directory. No trust on first use, automatic replacement, or retry with OpenPGP. Each address is a stable account UUID plus a device ID. Messages carry bytes. The local object format is not a network API.

Release gates include protected durable and atomic device storage, authenticated device enrollment and revocation, prekey replenishment, delivery to all verified devices, legacy history access, recovery without cloning live sessions, and independent review. The existing browser client has no native Node bindings. Never move private operations to the API. Review AGPL licensing and upstream support before distributing a client.

The pinned semver, uuid and zod overrides update transitive dependencies of @signalapp/types. Recheck on library upgrades.
