import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCards } from "../apps/client/phonebook.js";
test("vCard names and selected numbers only, including iOS labels and line folding", () => {
  const cards = parseCards(
    "TEL:12345\r\nBEGIN:VCARD\r\nFN:Мар\r\n ия\r\nitem1.TEL;TYPE=CELL:+1 (202) 555-0127\r\nTEL:tel:+12025550127\r\nEMAIL:user@test.invalid\nEND:VCARD\nBEGIN:VCARD\nN:Lee;Tim;;;\nTEL:55501\nTEL:*12345#\nTEL:abcd\nEND:VCARD\nBEGIN:VCARD\nTEL:44444",
  );
  assert.deepEqual(
    [...cards],
    [
      ["+12025550127", "Мария"],
      ["55501", "Tim Lee"],
    ],
  );
});
