import assert from "node:assert/strict";
import test from "node:test";
import { supportsPodActions } from "../src/utils/map-pod-actions.ts";

test("Polar Sink and unknown map components remain status-only", () => {
  for (const logKey of ["map-polarcap-1", "map-polar-sink", "map-new", "map-unknown", "map-overmap-extra", "server-group", ""]) {
    assert.equal(supportsPodActions({category: "map", logKey}), false);
  }
});

test("existing map and system targets keep their controls", () => {
  for (const logKey of ["map-survival-1", "map-overmap", "map-deepdesert", "map-social-arrakeen", "map-social-harkovillage"]) {
    assert.equal(supportsPodActions({category: "map", logKey}), true);
  }
  assert.equal(supportsPodActions({category: "system", logKey: "database"}), true);
});
