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
export async function identity(id, request, firstPublish) {
  const remote = await request("key");
  let local = await store(id);
  if (!local) {
    if (remote.armor) throw Error("restore");
    const pair = await pgp.generateKey({
      type: "curve25519",
      userIDs: [{ name: id }],
      date: new Date(
        Math.min(Date.now(), remote.serverTime ?? Date.now()) - 1000,
      ),
    });
    local = pair.privateKey;
    await store(id, local);
  }
  const secret = await pgp.readPrivateKey({ armoredKey: local });
  const pub = secret.toPublic();
  if (!remote.armor) {
    if (firstPublish) await firstPublish({ secret, id, pub });
    else await request("key", { armor: pub.armor() });
  } else if (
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
// Looking at the list must never establish trust on first use.
export async function contact(me, chat, request, expected, knownOnly = false) {
  if (knownOnly && !(await store(me.id + ":" + expected)))
    throw Error("missing");
  const { peer, armor } = await request("dialogs/" + chat + "/key");
  if (expected && expected !== peer) throw Error("changed");
  if (!armor) throw Error("missing");
  const pub = await pgp.readKey({ armoredKey: armor });
  const fingerprint = pub.getFingerprint();
  if (pub.isPrivate() || fingerprint === me.pub.getFingerprint())
    throw Error("changed");
  const key = me.id + ":" + peer;
  const pinned = await store(key);
  if (pinned && pinned !== fingerprint) throw Error("changed");
  if (!pinned && knownOnly) throw Error("missing");
  if (!pinned) await store(key, fingerprint);
  return { pub, peer, chat };
}
const strictKey = (me) => "verified-only:" + me.id;
export const strictMode = async (me) => (await store(strictKey(me))) === true;
export async function setStrictMode(me, on) {
  if ((await strictMode(me)) !== on)
    await store(strictKey(me), on ? true : null);
}
export async function requireTrust(me, to) {
  if ((await strictMode(me)) && !(await verifiedContact(me, to)))
    throw Error("unverified");
}
const trustKey = (me, to) =>
  [
    "verified",
    me.id,
    me.pub.getFingerprint(),
    to.peer,
    to.pub.getFingerprint(),
  ].join(":");
export async function verifiedContact(me, to) {
  return (await store(trustKey(me, to))) === true;
}
export async function verifyContact(me, to) {
  if (!(await verifiedContact(me, to))) await store(trustKey(me, to), true);
}
export async function seal(me, to, nonce, text, reply, attachment) {
  const content = [to.chat, me.id, to.peer, nonce, text];
  if (reply) content.push([reply.sender, reply.nonce]);
  if (attachment) {
    if (!reply) content.push(null);
    content.push(metadata(attachment));
  }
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
  if (!Array.isArray(payload) || payload.length < 5 || payload.length > 7)
    throw Error();
  const [chat, sender, peer, nonce, body, ref] = payload;
  if (
    chat !== to.chat ||
    sender !== row.sender_id ||
    peer !== (mine ? to.peer : me.id) ||
    nonce !== row.client_message_id ||
    (typeof body === "string"
      ? [...body].length > 4000
      : !Array.isArray(body?.action) ||
        JSON.stringify(body.action).length > 24500)
  )
    throw Error();
  if (payload.length === 5) return { body };
  const result = { body };
  if (payload.length === 7) {
    result.attachment = metadata(payload[6]);
    if (ref === null) return result;
  }
  if (
    !Array.isArray(ref) ||
    ref.length !== 2 ||
    (ref[0] !== me.id && ref[0] !== to.peer) ||
    typeof ref[1] !== "string" ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(ref[1]) ||
    (ref[0] === sender && ref[1] === nonce)
  )
    throw Error();
  return { ...result, reply: { sender: ref[0], nonce: ref[1] } };
}

// A contact portrait belongs to the viewer. Bind the decrypted value to the
// viewer and the contact before rendering it. The server sees only armor.
export async function protectPortrait(me, peer, data, alias = "") {
  return pgp.encrypt({
    message: await pgp.createMessage({
      text: JSON.stringify(["portrait-1", me.id, peer, data, alias]),
    }),
    encryptionKeys: me.pub,
    signingKeys: me.secret,
  });
}
export async function readPortrait(me, peer, armor, includeName = false) {
  const { data, signatures } = await pgp.decrypt({
    message: await pgp.readMessage({ armoredMessage: armor }),
    decryptionKeys: me.secret,
    verificationKeys: me.pub,
    expectSigned: true,
    config: { maxDecompressedMessageSize: 91000 },
  });
  if (signatures.length !== 1) throw Error();
  await signatures[0].verified;
  const [kind, owner, id, jpeg, alias = ""] = JSON.parse(data);
  if (
    kind !== "portrait-1" ||
    owner !== me.id ||
    id !== peer ||
    typeof alias !== "string" ||
    alias.length > 48 ||
    /[\p{Cc}\p{Bidi_Control}]/u.test(alias) ||
    (!(jpeg === null && alias) && !validPortrait(jpeg))
  )
    throw Error();
  return includeName ? { ownPhoto: jpeg, alias } : jpeg;
}
export function validPortrait(value) {
  return (
    typeof value === "string" &&
    value.length <= 87500 &&
    /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(value)
  );
}
export const fileLimit = 5 * 1024 * 1024;
const fileShapes = [
  "original",
  "circle",
  "square",
  "oval",
  "rectangle",
  "rounded",
];
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function safeName(value) {
  const cleaned = value
    .normalize("NFC")
    .replace(/[\\/:*?"<>|\p{C}]/gu, "_")
    .replace(/^[. ]+|[. ]+$/g, "");
  return [...cleaned].slice(-150).join("") || "file";
}
function metadata(file) {
  if (
    !file ||
    typeof file.id !== "string" ||
    !uuidPattern.test(file.id) ||
    typeof file.name !== "string" ||
    safeName(file.name) !== file.name ||
    !Number.isSafeInteger(file.size) ||
    file.size < 1 ||
    file.size > fileLimit ||
    typeof file.hash !== "string" ||
    !/^[a-f0-9]{64}$/.test(file.hash) ||
    !fileShapes.includes(file.shape) ||
    (file.thumb !== null &&
      (!validPortrait(file.thumb) || file.thumb.length > 7400))
  )
    throw Error();
  return {
    id: file.id,
    name: file.name,
    size: file.size,
    hash: file.hash,
    shape: file.shape,
    thumb: file.thumb,
  };
}
async function digest(bytes) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (n) => n.toString(16).padStart(2, "0"),
  ).join("");
}
export async function encryptFile(me, to, file) {
  if (!file.size || file.size > fileLimit)
    throw Object.assign(Error(), { status: 413 });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const body = await pgp.encrypt({
    message: await pgp.createMessage({ binary: bytes }),
    encryptionKeys: [me.pub, to.pub],
    signingKeys: me.secret,
  });
  return { body, hash: await digest(bytes) };
}
export async function decryptFile(me, to, msg, body) {
  const file = metadata(msg.attachment);
  if (msg.sender_id !== me.id && msg.sender_id !== to.peer) throw Error();
  const { data, signatures } = await pgp.decrypt({
    message: await pgp.readMessage({ armoredMessage: body }),
    decryptionKeys: me.secret,
    verificationKeys: msg.sender_id === me.id ? me.pub : to.pub,
    expectSigned: true,
    format: "binary",
    config: { maxDecompressedMessageSize: fileLimit + 65536 },
  });
  if (signatures.length !== 1) throw Error();
  await signatures[0].verified;
  if (data.length !== file.size || (await digest(data)) !== file.hash)
    throw Error();
  return data;
}

// Separate signed payload type from portraits and messages. Open only with
// this account's own verified key and bound the whole decrypted book.
export async function protectBook(me, entries) {
  const text = JSON.stringify(["gyert-phone-book-1", me.id, entries]);
  if (entries.length > 500 || new TextEncoder().encode(text).length > 90000)
    throw Object.assign(Error(), { status: 413 });
  return pgp.encrypt({
    message: await pgp.createMessage({ text }),
    encryptionKeys: me.pub,
    signingKeys: me.secret,
  });
}
export async function readBook(me, armor) {
  const { data, signatures } = await pgp.decrypt({
    message: await pgp.readMessage({ armoredMessage: armor }),
    decryptionKeys: me.secret,
    verificationKeys: me.pub,
    expectSigned: true,
    config: { maxDecompressedMessageSize: 91000 },
  });
  if (signatures.length !== 1) throw Error();
  await signatures[0].verified;
  const [type, owner, entries] = JSON.parse(data);
  if (
    type !== "gyert-phone-book-1" ||
    owner !== me.id ||
    !Array.isArray(entries) ||
    entries.length > 500 ||
    !entries.every(
      (e) =>
        Array.isArray(e) &&
        e.length === 2 &&
        typeof e[0] === "string" &&
        /^\+?[0-9]{5,18}$/.test(e[0]) &&
        typeof e[1] === "string" &&
        e[1].length <= 80 &&
        !/[\p{Cc}\p{Bidi_Control}]/u.test(e[1]),
    )
  )
    throw Error();
  return entries;
}
export async function packAI(me, entries) {
  const data = () => JSON.stringify(["gyert-assistant-1", me.id, entries]);
  while (
    entries.length > 100 ||
    new TextEncoder().encode(data()).length > 89000
  )
    entries.splice(0, 2);
  return pgp.encrypt({
    message: await pgp.createMessage({ text: data() }),
    encryptionKeys: me.pub,
    signingKeys: me.secret,
  });
}
export async function unpackAI(me, armor) {
  const { data, signatures } = await pgp.decrypt({
    message: await pgp.readMessage({ armoredMessage: armor }),
    decryptionKeys: me.secret,
    verificationKeys: me.pub,
    expectSigned: true,
    config: { maxDecompressedMessageSize: 91000 },
  });
  if (signatures.length !== 1) throw Error();
  await signatures[0].verified;
  const [tag, id, rows] = JSON.parse(data);
  if (
    tag !== "gyert-assistant-1" ||
    id !== me.id ||
    !Array.isArray(rows) ||
    rows.length > 100 ||
    !rows.every(
      (x) =>
        ["user", "assistant"].includes(x.role) && typeof x.content === "string",
    )
  )
    throw Error();
  return rows;
}

// Separate login and backup material. Never send the second half to the API.
const hexBytes = (bytes) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export function syncSalt() {
  return hexBytes(crypto.getRandomValues(new Uint8Array(32)));
}
export async function deriveSync(password, salt) {
  if (
    typeof salt !== "string" ||
    !/^([a-f0-9]{64})$/.test(salt) ||
    !password ||
    password.length > 128 ||
    password.length < 12 ||
    password.includes("\0")
  )
    throw Error();
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bytes = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        hash: "SHA-512",
        salt: enc.encode("gyert-login-v1:" + salt),
        iterations: 310000,
      },
      key,
      512,
    ),
  );
  const result = {
    credential: hexBytes(bytes.subarray(0, 32)),
    wrap: hexBytes(bytes.subarray(32)),
  };
  bytes.fill(0);
  return result;
}
export async function syncEnvelope(me, wrap) {
  const armor = await backup(me, wrap);
  const test = await pgp.decryptKey({
    privateKey: await pgp.readPrivateKey({ armoredKey: armor }),
    passphrase: wrap,
  });
  if (test.getFingerprint() !== me.pub.getFingerprint()) throw Error();
  return armor;
}
export async function sealSavedFile(
  me,
  id,
  file,
  source = "",
  shape = "original",
) {
  if (!file.size || file.size > fileLimit)
    throw Object.assign(Error(), { status: 413 });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const attachment = metadata({
    id,
    name: safeName(file.name),
    size: file.size,
    hash: await digest(bytes),
    shape,
    thumb: null,
  });
  const media = await pgp.encrypt({
    message: await pgp.createMessage({ binary: bytes }),
    encryptionKeys: me.pub,
    signingKeys: me.secret,
  });
  const armor = await packSaved(
    me,
    id,
    attachment.name,
    Date.now(),
    source,
    attachment,
  );
  return { id, armor, media };
}
export async function packSaved(
  me,
  id,
  body,
  time = Date.now(),
  source = "",
  attachment = null,
) {
  if (!body.trim() || [...body].length > 4000) throw Error("limit");
  return pgp.encrypt({
    message: await pgp.createMessage({
      text: JSON.stringify([
        "gyert-saved-1",
        me.id,
        id,
        body,
        time,
        source,
        attachment,
      ]),
    }),
    encryptionKeys: me.pub,
    signingKeys: me.secret,
  });
}
export async function unpackSaved(me, id, armor) {
  const { data, signatures } = await pgp.decrypt({
    message: await pgp.readMessage({ armoredMessage: armor }),
    decryptionKeys: me.secret,
    verificationKeys: me.pub,
    expectSigned: true,
    config: { maxDecompressedMessageSize: 30000 },
  });
  if (signatures.length !== 1) throw Error();
  await signatures[0].verified;
  const [tag, owner, key, body, time, source = "", attachment = null] =
    JSON.parse(data);
  if (
    tag !== "gyert-saved-1" ||
    owner !== me.id ||
    key !== id ||
    typeof source !== "string" ||
    source.length > 64 ||
    typeof body !== "string" ||
    !body.trim() ||
    [...body].length > 4000 ||
    !Number.isSafeInteger(time) ||
    !Number.isFinite(new Date(time).getTime())
  )
    throw Error();
  if (attachment !== null && metadata(attachment).id !== id) throw Error();
  return { id, body, time, source, attachment };
}
