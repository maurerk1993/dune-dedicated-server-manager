import copy
import importlib.util
import json
from pathlib import Path
import unittest


MODULE = Path(__file__).resolve().parents[1] / "build-spice-radar-atlas.py"
spec = importlib.util.spec_from_file_location("spice_radar_atlas", MODULE)
atlas = importlib.util.module_from_spec(spec)
spec.loader.exec_module(atlas)


def example():
    return {"schemaVersion": 1, "layouts": [{
        "build": "1111111-0-shipping", "layout": 4, "allLargeSitesReviewed": True,
        "sectorBoundsCm": [0, 0, 90, 90],
        "largeSites": [
            {"sector": "I1", "positionCm": [0, 0, 0], "verifiedFieldId": "0"},
            {"sector": "A9", "positionCm": [89, 89, -1]},
        ],
    }]}


class SpiceAtlasTests(unittest.TestCase):
    def test_rebuild_matches_committed_atlas(self):
        source = json.loads(atlas.SOURCE.read_text("utf-8"))
        self.assertEqual(atlas.compile_atlas(source), json.loads(atlas.ATLAS.read_text("utf-8")))
        supported = [layout for layout in source["layouts"] if layout["build"] == "2196818-0-shipping"]
        self.assertEqual({row["layout"] for row in supported}, set(range(12)))
        self.assertEqual(sum(len(row["largeSites"]) for row in supported), 57)

    def test_verified_and_candidate_ids_never_go_through_float(self):
        row = atlas.compile_atlas(example())["layouts"][0]
        self.assertNotIn("activityModel", row)
        self.assertNotIn("candidateFieldId", row["pits"][0])
        self.assertEqual(row["pits"][0]["fieldId"], "0")
        candidate = row["pits"][1]
        self.assertIsNone(candidate["fieldId"])
        self.assertIsInstance(candidate["candidateFieldId"], str)
        self.assertGreater(int(candidate["candidateFieldId"]), 2**53)
        self.assertEqual(row["pits"][0]["x"], 0)
        self.assertLess(candidate["y"], 1)

    def test_each_lane_preserves_the_original_sign_past_the_signed_edge(self):
        # The native representation keeps the sign even when the low bits
        # alias another coordinate. A raw 21-bit mask flips it at this edge.
        edge = 1 << 20
        for coordinate, lane in [(edge + 7, 7), (-edge - 1, 2 * edge - 1),
                                 (edge, 0), (-2 * edge, edge)]:
            for axis in range(3):
                with self.subTest(coordinate=coordinate, axis=axis):
                    position = [0, 0, 0]
                    position[axis] = coordinate
                    self.assertEqual(atlas.field_id(*position), str(lane << (21 * axis)))

    def test_layout_six_i5_matches_the_reviewed_native_key_at_its_original_pin(self):
        source = json.loads(atlas.SOURCE.read_text("utf-8"))
        row = next(row for row in source["layouts"] if row["build"] == "2196818-0-shipping" and row["layout"] == 6)
        index = next(i for i, site in enumerate(row["largeSites"]) if site["sector"] == "I5")
        compiled = atlas.compile_atlas({"schemaVersion": 1, "layouts": [row]})
        self.assertEqual(compiled["layouts"][0]["pits"][index], {
            "fieldId": "9205150785407447840", "x": 0.4791666666666667, "y": 0.0625,
        })

    def test_rejects_invalid_layouts(self):
        for change in [
            {"allLargeSitesReviewed": False}, {"build": "latest"}, {"layout": True},
            {"sectorBoundsCm": [0, 10, 0, 0]}, {"activityModel": "unitGuess"},
            {"largeSites": []}, {"largeSites": [{} for _ in range(33)]},
            {"largeSites": [{"positionCm": [0, 0, -1], "sector": "A1"}]},
            {"largeSites": [{"positionCm": [90, 0, 0], "sector": "I9"}]},
            {"largeSites": [{"positionCm": [0.5, 0, 0], "sector": "I1"}]},
            {"largeSites": [{"positionCm": [0, 0, 0], "sector": "I1", "verifiedFieldId": "1"}]},
        ]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                data = example()
                data["layouts"][0].update(change)
                atlas.compile_atlas(data)

    def test_duplicate_layout_and_edge_alias(self):
        data = example()
        data["layouts"].append(copy.deepcopy(data["layouts"][0]))
        with self.assertRaisesRegex(ValueError, "duplicate layout"):
            atlas.compile_atlas(data)
        data = example()
        row = data["layouts"][0]
        row["sectorBoundsCm"] = [0, 0, 1 << 21, 90]
        # XY alias still ambiguous even when the two sites carry different Z.
        row["largeSites"][1] = {"positionCm": [1 << 20, 0, -1], "sector": "I5"}
        with self.assertRaisesRegex(ValueError, "aliased"):
            atlas.compile_atlas(data)

    def test_can_verify_a_surveyed_site_at_an_independently_observed_height(self):
        source = json.loads(atlas.SOURCE.read_text("utf-8"))
        row = copy.deepcopy(next(row for row in source["layouts"] if row["layout"] == 0))
        source["layouts"] = [row]
        original = atlas.compile_atlas(source)["layouts"][0]["pits"][0]
        site = row["largeSites"][0]
        x, y, _ = atlas.survey_position(site, row["sectorBoundsCm"], row["surveyTieBreakCm"])
        observed = atlas.field_id(x, y, -3127)
        site.update(verifiedHeightCm=-3127, verifiedFieldId=observed)
        updated = atlas.compile_atlas(source)["layouts"][0]["pits"][0]
        self.assertEqual(updated, {"fieldId": observed, "x": original["x"], "y": original["y"]})
        for height, field_id in [(-3127, None), (True, observed), (1 << 21, observed),
                                 (-3127, atlas.field_id(x + 1, y, -3127)),
                                 (-3127, atlas.field_id(x, y, -3128))]:
            with self.subTest(height=height, field_id=field_id), self.assertRaises(ValueError):
                site.update(verifiedHeightCm=height, verifiedFieldId=field_id)
                atlas.compile_atlas(source)

    def test_reviewed_subcells_use_exact_rational_grid_and_bounded_tiebreak(self):
        bounds = [-1270000, -1270000, 1168400, 1168400]
        self.assertEqual(atlas.survey_position({"sector": "F5", "subcell": [3, 2]}, bounds, [1, 1]),
                         (0, -304800, -4144))
        for bad in [[-2, 0], [1, 5000], []]:
            with self.assertRaisesRegex(ValueError, "rounding tie"):
                atlas.survey_position({"sector": "F5", "subcell": [3, 2]}, bounds, bad)

    def test_reused_site_must_already_exist_in_the_same_build_and_sector(self):
        data = example()
        reuse = {**data["layouts"][0], "layout": 1, "largeSites": [{"sector": "A9", "reuseSectorFromLayout": 4}]}
        data["layouts"].insert(0, reuse)
        source, origin = atlas.compile_atlas(data)["layouts"]
        self.assertEqual(source["pits"][0], origin["pits"][1])
        for change in [{"build": "2222222-0-shipping"}, {"largeSites": [{"sector": "F5", "reuseSectorFromLayout": 4}]}]:
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "original anchor"):
                sample = copy.deepcopy(data)
                sample["layouts"][0].update(change)
                atlas.compile_atlas(sample)
