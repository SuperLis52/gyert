import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";

test("official channel enrollment handles existing, new and opted-out members", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
 CREATE TABLE identities(user_id uuid PRIMARY KEY);
 INSERT INTO identities SELECT gen_random_uuid() FROM generate_series(1,2);
 CREATE TABLE rooms(id int PRIMARY KEY,verified bool,kind text);
 INSERT INTO rooms VALUES(1,true,'channel'),(2,false,'channel');
 CREATE TABLE room_members(room_id int,user_id uuid,PRIMARY KEY(room_id,user_id));
 INSERT INTO room_members SELECT 1,user_id FROM identities LIMIT 1;
`);
  await db.exec(
    await readFile(
      new URL("../db/migrations/025_official.sql", import.meta.url),
      "utf8",
    ),
  );
  const read = async () =>
    (await db.query("SELECT room_id FROM room_members")).rows.map(
      (r) => r.room_id,
    );
  assert.deepEqual(await read(), [1, 1]);
  await db.exec("INSERT INTO identities VALUES(gen_random_uuid())");
  assert.deepEqual(await read(), [1, 1, 1]);
  await db.exec(
    "DELETE FROM room_members; INSERT INTO identities VALUES(gen_random_uuid())",
  );
  assert.deepEqual(await read(), [1]);
});
