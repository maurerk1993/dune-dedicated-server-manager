import assert from "node:assert/strict";
import test from "node:test";
import {
  findExactItem, isReferenceOnly, itemPickerLabel, itemSuggestions,
} from "../src/utils/item-picker.ts";

const normal = { id: "Widget", name: "Fixture widget", source: "Materials", category: "materials" };
const old = { ...normal, id: "Legacy", name: "Legacy", availability: "referenceOnly" };

test("reference entries need an exact ID, even when an override returns them in suggestions", () => {
  for (const query of ["", "Leg", "Fixture widget"]) {
    assert.deepEqual(itemSuggestions([old, normal], query), [normal]);
  }
  assert.deepEqual(itemSuggestions([normal, old], "  LEGACY "), [old, normal]);
  assert.equal(isReferenceOnly(old), true);
});

test("an old service row without availability works, and exact IDs win over alphabetical names", () => {
  const other = { ...normal, id: "WidgetCase", name: "A case" };
  assert.equal(isReferenceOnly(normal), false);
  assert.deepEqual(itemSuggestions([other, normal], "widget"), [normal, other]);
  assert.equal(findExactItem([other, normal], " WIDGET "), normal);
  assert.equal(findExactItem([other, normal], "Widg"), undefined);
});

test("saved reference selections show a warning and name fallback doesn't duplicate the ID", () => {
  assert.equal(itemPickerLabel(old), "Reference only · Legacy");
  assert.equal(itemPickerLabel({ ...normal, name: "" }), "Widget");
  assert.equal(itemPickerLabel(normal), "Fixture widget · Widget");
});
