import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { parse } from "yaml";
import Ajv from "ajv/dist/2020.js";
import formats from "ajv-formats";

const schema = JSON.parse(await readFile(process.argv[2], "utf8"));
const blueprint = parse(await readFile("render.yaml", "utf8"));
const ajv = new Ajv({ strict: false, allErrors: true });
formats(ajv);
const validate = ajv.compile(schema);
assert.ok(validate(blueprint), ajv.errorsText(validate.errors));
const { services, databases } = blueprint;
assert.equal(services.length, 1);
assert.equal(databases.length, 1);
for (const entry of [...services, ...databases])
  assert.equal(entry.plan, "free");
assert.equal(services[0].autoDeployTrigger, "off");
assert.deepEqual(databases[0].ipAllowList, []);
console.log("Blueprint schema and free plan checks passed");
