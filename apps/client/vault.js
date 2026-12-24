// The same OpenPGP.js release is installed by npm in CI and served from this origin.
const pgp = await (import.meta.url.startsWith("file:")
  ? import("openpgp")
  : import("./openpgp.mjs"));
function store(name, value) {
  return new Promise((resolve, reject) => {
    const db = indexedDB.open("gyert-keys", 1);
    db.onupgradeneeded = () => db.result.createObjectStore("vault");
    db.onerror = () => reject(db.error);
    db.onsuccess = () => {
      const tx = db.result.transaction(
        "vault",
        value === undefined ? "readonly" : "readwrite",
      );
      const records = tx.objectStore("vault");
      const operation =
        value === undefined
          ? records.get(name)
          : value === null
            ? records.delete(name)
            : records.add(value, name);
      tx.oncomplete = () => {
        db.result.close();
        resolve(operation.result);
      };
      tx.onabort = () => {
        db.result.close();
        reject(tx.error);
      };
    };
  });
}
export async function identity(id, request) {
  const remote = await request("key");
  let local = await store(id);
  if (!local) {
    if (remote.armor) throw Error("restore");
    const pair = await pgp.generateKey({
      type: "curve25519",
      userIDs: [{ name: id }],
    });
    local = pair.privateKey;
    await store(id, local);
  }
  const secret = await pgp.readPrivateKey({ armoredKey: local });
  const pub = secret.toPublic();
  if (!remote.armor) await request("key", { armor: pub.armor() });
  else if (
    pub.getFingerprint() !==
    (await pgp.readKey({ armoredKey: remote.armor })).getFingerprint()
  )
    throw Error("mismatch");
  return { secret, id, pub };
}
export const forget = (id) => store(id, null);
export async function backup(me, passphrase) {
  if (passphrase.length < 16) throw Error();
  return (await pgp.encryptKey({ privateKey: me.secret, passphrase })).armor();
}
export async function restore(id, request, armoredKey, passphrase) {
  const secret = await pgp.decryptKey({
    privateKey: await pgp.readPrivateKey({ armoredKey }),
    passphrase,
  });
  const remote = await request("key");
  const pub = await pgp.readKey({ armoredKey: remote.armor });
  if (secret.getFingerprint() !== pub.getFingerprint()) throw Error();
  await store(id, secret.armor());
}
export async function contact(me, chat, request) {
  const { peer, armor } = await request("dialogs/" + chat + "/key");
  if (!armor) throw Error("missing");
  const pub = await pgp.readKey({ armoredKey: armor });
  const fingerprint = pub.getFingerprint();
  const key = me.id + ":" + peer;
  const pinned = await store(key);
  if (pinned && pinned !== fingerprint) throw Error("changed");
  if (!pinned) await store(key, fingerprint);
  return { pub, peer, chat };
}
export async function seal(me, to, nonce, text, reply) {
  const content = [to.chat, me.id, to.peer, nonce, text];
  if (reply) content.push([reply.sender, reply.nonce]);
  const message = await pgp.createMessage({
    text: JSON.stringify(content),
  });
  return pgp.encrypt({
    message,
    encryptionKeys: [me.pub, to.pub],
    signingKeys: me.secret,
  });
}
export async function unseal(me, to, row) {
  return (await openMessage(me, to, row)).body;
}
export async function openMessage(me, to, row) {
  const mine = row.sender_id === me.id;
  if (!mine && row.sender_id !== to.peer) throw Error();
  const message = await pgp.readMessage({ armoredMessage: row.body });
  const { data, signatures } = await pgp.decrypt({
    message,
    decryptionKeys: me.secret,
    verificationKeys: mine ? me.pub : to.pub,
    expectSigned: true,
    config: { maxDecompressedMessageSize: 65536 },
  });
  if (signatures.length !== 1) throw Error();
  await signatures[0].verified;
  const payload = JSON.parse(data);
  if (!Array.isArray(payload) || payload.length < 5 || payload.length > 6)
    throw Error();
  const [chat, sender, peer, nonce, body, ref] = payload;
  if (
    chat !== to.chat ||
    sender !== row.sender_id ||
    peer !== (mine ? to.peer : me.id) ||
    nonce !== row.client_message_id ||
    typeof body !== "string" ||
    [...body].length > 4000
  )
    throw Error();
  if (payload.length === 5) return { body };
  if (
    !Array.isArray(ref) ||
    ref.length !== 2 ||
    (ref[0] !== me.id && ref[0] !== to.peer) ||
    typeof ref[1] !== "string" ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(ref[1]) ||
    (ref[0] === sender && ref[1] === nonce)
  )
    throw Error();
  return { body, reply: { sender: ref[0], nonce: ref[1] } };
}
