"""Offline checks for the pinned import; run python -m unittest discover -s scripts/tests."""
import importlib.util
import json
from pathlib import Path
import unittest


SCRIPTS = Path(__file__).resolve().parents[1]
DATA = SCRIPTS.parent / "crates/dune-server-service/data"
spec = importlib.util.spec_from_file_location("catalog_import", SCRIPTS / "merge-blood-and-ice-catalogs.py")
catalog_import = importlib.util.module_from_spec(spec)
spec.loader.exec_module(catalog_import)


def base(item_id, name):
    return {"id": item_id, "name": name, "source": "Weapons", "category": "weapons"}


class MergeTests(unittest.TestCase):
    def test_alias_sources_and_safety_metadata_survive_repeated_merge(self):
        item = base("OneID", "Current name")
        prior = [dict(item, stackMax=1), dict(item, name="Old label", source="Placeables", stackMax=1)]
        merged = catalog_import.merge_items([item], prior)
        self.assertEqual(merged, [dict(item, stackMax=1, aliases=["Old label"])])
        self.assertEqual(catalog_import.merge_items([item], merged), merged)
        self.assertEqual(catalog_import.merge_items([item], prior[::-1]), merged)

    def test_conflicting_or_missing_ids_require_review(self):
        item = base("OneID", "A")
        with self.assertRaisesRegex(ValueError, "Conflicting grant metadata"):
            catalog_import.merge_items([item], [dict(item, stackMax=1), dict(item, stackMax=2)])
        with self.assertRaisesRegex(ValueError, "missing fork ID"):
            catalog_import.merge_items([], [item])
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            catalog_import.merge_items([item, dict(item, id="oneid")], [])

    def test_names_and_ids_are_not_grading_or_deprecation_proof(self):
        plain = [base("T6_Unique_Example", "Unique"), base("D_Example", "D_Example"),
                 base("ItemSchematic", "PH_Example"), base("StoryItem", "Blood test result")]
        self.assertEqual(catalog_import.merge_items(plain, []), plain)
        marked = [base("Sample_deprecated", "Sample"), base("UnusedID", "XX_NOTUSED_Sample"),
                  base("SampleCut", "XX_CUT"), base("SampleOld", "OLDDONOTUSE_Sample")]
        self.assertTrue(all(i.get("availability") == "referenceOnly"
                            for i in catalog_import.merge_items(marked, [])))

    def test_blood_and_ice_bundle(self):
        rows = json.loads((DATA / "items.json").read_bytes())
        by_id = catalog_import.unique_by_id(rows)
        self.assertEqual(len(by_id), 4744)
        self.assertEqual(sum(bool(r.get("gradeable")) for r in rows), 378)
        self.assertEqual(sum(r.get("stackMax", 1) > 1 for r in rows), 106)
        self.assertEqual(sum(r.get("availability") == "referenceOnly" for r in rows), 488)
        self.assertEqual(by_id["uniquethumper_02"]["aliases"], ["Clapper Mk2"])
        self.assertEqual(by_id["uniquethumper_03"]["aliases"], ["Clapper Mk3"])
        self.assertEqual(by_id["b1c4_unique_dirk1"]["name"], "The Beast's Tithe")
        self.assertNotIn("gradeable", by_id["b1c4_unique_dirk1"])
        vehicles = catalog_import.unique_by_id(json.loads((DATA / "vehicles.json").read_bytes()))
        self.assertEqual(len(vehicles), 10)
        self.assertEqual(vehicles["watercontainervehicle"]["templates"], ["Container"])
        self.assertNotIn("T&_Polar", vehicles["treadwheel"]["templates"])
        self.assertNotIn("T6_Polar", vehicles["treadwheel"]["templates"])
        self.assertIn("T6_Polar", vehicles["sandbike"]["templates"])
        skills = catalog_import.unique_by_id(json.loads((DATA / "skill-modules.json").read_bytes()))
        self.assertEqual(len(skills), 146)
        self.assertEqual(skills["skills.attribute.explorer6"]["name"], "Cartographer")
