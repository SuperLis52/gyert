import { DatabaseSync } from "node:sqlite";
import { serialize, deserialize } from "node:v8";
import { Buffer } from "node:buffer";
import {
  randomBytes,
  createCipheriv,
  createDecipheriv,
  KeyObject,
} from "node:crypto";
import { ProtocolAddress } from "@signalapp/libsignal-client";
import { EphemeralDevice } from "./signal.js";

// The native shell must supply a separate per-device key from secure storage.
export async function localDevice(
  path,
  key,
  uuid,
  deviceId,
  { create = false } = {},
) {
  if (
    !(key instanceof KeyObject) ||
    key.type !== "secret" ||
    key.symmetricKeySize !== 32
  )
    throw Error("Expected device key");
  const address = ProtocolAddress.new(uuid, deviceId);
  const name = address.toString();
  const aad = (rev) =>
    Buffer.from(JSON.stringify(["gyert.native.state", 1, name, rev]));
  const db = new DatabaseSync(path);
  const store = {
    read() {
      const row = db
        .prepare("SELECT revision,nonce,tag,payload FROM devices WHERE name=?")
        .get(name);
      if (!row) return null;
      const cipher = createDecipheriv("aes-256-gcm", key, row.nonce);
      cipher.setAAD(aad(row.revision));
      cipher.setAuthTag(row.tag);
      const plain = Buffer.concat([cipher.update(row.payload), cipher.final()]);
      try {
        return {
          revision: row.revision,
          state: structuredClone(deserialize(plain)),
        };
      } finally {
        plain.fill(0);
      }
    },
    commit(previous, state) {
      const revision = previous + 1,
        nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(aad(revision));
      const plain = serialize(state);
      try {
        const payload = Buffer.concat([cipher.update(plain), cipher.final()]);
        const args = [revision, nonce, cipher.getAuthTag(), payload, name];
        const result =
          previous === 0
            ? db
                .prepare(
                  "INSERT INTO devices(revision,nonce,tag,payload,name) VALUES(?,?,?,?,?)",
                )
                .run(...args)
            : db
                .prepare(
                  "UPDATE devices SET revision=?,nonce=?,tag=?,payload=? WHERE name=? AND revision=?",
                )
                .run(...args, previous);
        if (result.changes !== 1) throw Error("Concurrent device update");
      } finally {
        plain.fill(0);
      }
    },
  };
  let tail = Promise.resolve(),
    closed = false;
  const run = (method, ...args) => {
    if (closed) return Promise.reject(Error("Device closed"));
    const task = tail.then(() =>
      EphemeralDevice.stored(store, uuid, deviceId, method, args),
    );
    tail = task.catch(() => {});
    return task;
  };
  try {
    db.exec(
      "PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS devices(name TEXT PRIMARY KEY,revision INTEGER NOT NULL,nonce BLOB NOT NULL,tag BLOB NOT NULL CHECK(length(tag)=16),payload BLOB NOT NULL) STRICT",
    );
    await run(create ? "create" : "publicIdentity");
  } catch (e) {
    db.close();
    throw e;
  }
  return Object.freeze({
    address,
    publicIdentity: () => run("publicIdentity"),
    pinVerifiedDevice: (peer, pub) => run("pinVerifiedDevice", peer, pub),
    establish: (peer, bundle) => run("establish", peer, bundle),
    issueBundle: () => run("issueBundle"),
    send: (peer, data) => run("send", peer, Uint8Array.from(data)),
    receive: (peer, msg) =>
      run("receive", peer, {
        protocol: msg.protocol,
        type: msg.type,
        body: Uint8Array.from(msg.body),
      }),
    async close() {
      if (closed) return;
      closed = true;
      await tail;
      db.close();
    },
  });
}
