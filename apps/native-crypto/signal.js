// Native client only. Never import into the API or upload a device's private state.
import * as S from "@signalapp/libsignal-client";
import { randomInt } from "node:crypto";
const id = () => randomInt(1, 0x7fffffff);
const requireKey = (map, n) => {
  if (!map.has(n)) throw Error("Unavailable prekey");
  return map.get(n);
};
class Identities extends S.IdentityKeyStore {
  #private = S.PrivateKey.generate();
  #registration = randomInt(1, 16381);
  #peers = new Map();
  constructor(state) {
    super();
    if (state) {
      this.#private = S.PrivateKey.deserialize(state.key);
      this.#registration = state.registration;
      this.#peers = new Map(
        state.peers.map(([name, k]) => [name, S.PublicKey.deserialize(k)]),
      );
    }
  }
  snapshot() {
    return {
      key: this.#private.serialize(),
      registration: this.#registration,
      peers: Array.from(this.#peers, ([name, k]) => [name, k.serialize()]),
    };
  }
  async getIdentityKey() {
    return this.#private;
  }
  async getLocalRegistrationId() {
    return this.#registration;
  }
  async getIdentity(a) {
    return this.#peers.get(a.toString()) ?? null;
  }
  async isTrustedIdentity(a, k) {
    return (await this.getIdentity(a))?.equals(k) ?? false;
  }
  async saveIdentity(a, k) {
    if (!(await this.isTrustedIdentity(a, k))) throw Error("Unverified device");
    return S.IdentityChange.NewOrUnchanged;
  }
  pin(a, k) {
    const previous = this.#peers.get(a.toString());
    if (previous && !previous.equals(k)) throw Error("Device identity changed");
    this.#peers.set(a.toString(), k);
  }
}
class Sessions extends S.SessionStore {
  constructor(records) {
    super();
    this.records = records;
  }
  async saveSession(a, r) {
    this.records.set(a.toString(), r.serialize());
  }
  async getSession(a) {
    const b = this.records.get(a.toString());
    return b ? S.SessionRecord.deserialize(b) : null;
  }
  async getExistingSessions(aa) {
    return Promise.all(
      aa.map(async (a) =>
        S.SessionRecord.deserialize(requireKey(this.records, a.toString())),
      ),
    );
  }
}
// Disposable, serialized state for isolated compatibility tests. No disk persistence.
export class EphemeralDevice {
  #identity = new Identities();
  #sessions = new Map();
  #keys = new Map();
  #signed = new Map();
  #kem = new Map();
  #tail = Promise.resolve();
  static async stored(store, uuid, deviceId, method, args) {
    const row = store.read();
    const device = new EphemeralDevice(uuid, deviceId);
    if (row) {
      const state = row.state;
      const records = (entries, type) =>
        new Map(entries.map(([n, v]) => [n, type.deserialize(v)]));
      device.#identity = new Identities(state.identity);
      device.#sessions = new Map(state.sessions);
      device.#keys = records(state.keys, S.PreKeyRecord);
      device.#signed = records(state.signed, S.SignedPreKeyRecord);
      device.#kem = records(state.kem, S.KyberPreKeyRecord);
    }
    if (!row && method !== "create") throw Error("Missing device state");
    if (row && method === "create") throw Error("Device already exists");
    if (
      ![
        "create",
        "pinVerifiedDevice",
        "publicIdentity",
        "establish",
        "issueBundle",
        "send",
        "receive",
      ].includes(method)
    )
      throw Error("Unknown operation");
    const result = method === "create" ? null : await device[method](...args);
    const records = (map) => Array.from(map, ([n, v]) => [n, v.serialize()]);
    if (method !== "publicIdentity")
      store.commit(row?.revision ?? 0, {
        identity: device.#identity.snapshot(),
        sessions: [...device.#sessions],
        keys: records(device.#keys),
        signed: records(device.#signed),
        kem: records(device.#kem),
      });
    return result;
  }
  constructor(uuid, deviceId) {
    Object.defineProperty(this, "address", {
      value: S.ProtocolAddress.new(uuid, deviceId),
    });
  }
  async publicIdentity() {
    return (await this.#identity.getIdentityKey()).getPublicKey();
  }
  // Caller must verify this public key independently of bundle delivery.
  pinVerifiedDevice(a, k) {
    this.#identity.pin(a, k);
  }
  async issueBundle() {
    const identity = await this.#identity.getIdentityKey();
    const one = S.PrivateKey.generate(),
      signed = S.PrivateKey.generate(),
      pq = S.KEMKeyPair.generate();
    const a = id(),
      b = id(),
      c = id();
    if (this.#keys.has(a) || this.#signed.has(b) || this.#kem.has(c))
      throw Error("Prekey collision");
    const sig = identity.sign(signed.getPublicKey().serialize()),
      pqSig = identity.sign(pq.getPublicKey().serialize());
    const reg = await this.#identity.getLocalRegistrationId();
    this.#keys.set(a, S.PreKeyRecord.new(a, one.getPublicKey(), one));
    this.#signed.set(
      b,
      S.SignedPreKeyRecord.new(
        b,
        Date.now(),
        signed.getPublicKey(),
        signed,
        sig,
      ),
    );
    this.#kem.set(c, S.KyberPreKeyRecord.new(c, Date.now(), pq, pqSig));
    return S.PreKeyBundle.new(
      reg,
      this.address.deviceId(),
      a,
      one.getPublicKey(),
      b,
      signed.getPublicKey(),
      sig,
      identity.getPublicKey(),
      c,
      pq.getPublicKey(),
      pqSig,
    );
  }
  #run(action) {
    const task = this.#tail.then(async () => {
      const sessions = new Sessions(new Map(this.#sessions));
      const used = [],
        usedPQ = [];
      const result = await action(sessions, {
        getPreKey: async (n) => requireKey(this.#keys, n),
        removePreKey: async (n) => {
          used.push(n);
        },
        getSignedPreKey: async (n) => requireKey(this.#signed, n),
        getKyberPreKey: async (n) => requireKey(this.#kem, n),
        markKyberPreKeyUsed: async (n) => {
          usedPQ.push(n);
        },
      });
      this.#sessions = sessions.records;
      for (const n of used) this.#keys.delete(n);
      for (const n of usedPQ) this.#kem.delete(n);
      return result;
    });
    this.#tail = task.catch(() => {});
    return task;
  }
  establish(peer, bundle) {
    return this.#run(async (sessions) => {
      if (
        bundle.deviceId() !== peer.deviceId() ||
        bundle.preKeyId() === null ||
        !(await this.#identity.isTrustedIdentity(peer, bundle.identityKey()))
      )
        throw Error("Unverified bundle");
      if (await sessions.getSession(peer))
        throw Error("Session already established");
      await S.processPreKeyBundle(
        bundle,
        peer,
        this.address,
        sessions,
        this.#identity,
      );
    });
  }
  send(peer, bytes) {
    const content = Uint8Array.from(bytes);
    return this.#run(async (sessions) => {
      const msg = await S.signalEncrypt(
        content,
        peer,
        this.address,
        sessions,
        this.#identity,
      );
      return {
        protocol: "gyert.signal.v1",
        type: msg.type(),
        body: msg.serialize(),
      };
    });
  }
  receive(peer, { protocol, type, body }) {
    if (protocol !== "gyert.signal.v1")
      return Promise.reject(Error("Unsupported protocol"));
    const data = Uint8Array.from(body);
    return this.#run(async (sessions, keys) => {
      const args = [peer, this.address, sessions, this.#identity];
      if (type === S.CiphertextMessageType.PreKey)
        return S.signalDecryptPreKey(
          S.PreKeySignalMessage.deserialize(data),
          ...args,
          keys,
          keys,
          keys,
        );
      if (type === S.CiphertextMessageType.Whisper)
        return S.signalDecrypt(S.SignalMessage.deserialize(data), ...args);
      throw Error("Unsupported message");
    });
  }
}
