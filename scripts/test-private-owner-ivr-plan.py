"""Synthetic tests for the read-only staging planner; no network."""

import importlib.util
import pathlib
import unittest

p = pathlib.Path(__file__).with_name("private-owner-ivr-plan.py")
spec = importlib.util.spec_from_file_location("plan", p)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


class PlannerTest(unittest.TestCase):
    def setUp(self):
        self.owner = "0500000001"  # synthetic only
        self.rows = {
            name: {"id": int(id), "trash": 0, "disabled": 0, "settings": {}, "security": {}}
            for name, id in mod.IDS.items()
        }
        self.rows["root"].update(type="menu", settings={"maxDigits": "1"})
        self.rows["private"].update(
            type="stream",
            settings={"streamId": "synthetic"},
            security={
                "S1": {
                    "securityType": "whitelist",
                    "whitelist": [self.owner],
                    "whitelistTemplate": [],
                    "foreignAllowed": False,
                    "securityYes": "enter",
                    "securityNone": "back",
                }
            },
        )
        self.rows["radio"].update(
            type="audioPlayer", belowExtension=int(mod.IDS["root"]), extension="14"
        )
        self.rows["router"].update(type="stream", extension="7")
        self.rows["ad_alias"].update(type="goTo", settings={"goToPath": "/50"})
        self.rows["pilot_alias"].update(type="goTo", settings={"goToPath": "/888"})
        self.rows["pilot"].update(type="stream", extension="888")
        self.rows["service"].update(
            type="api", settings={"url": "https://example.invalid/v1/technoline/ivr/service"}
        )
        self.tree = {
            "10863": {
                "children": {
                    mod.IDS["private"]: {"children": {}},
                    mod.IDS["service"]: {"children": {}},
                }
            }
        }

    def plan(self, pilot=True):
        return mod.build_plan(self.tree, self.rows, self.owner, pilot)

    def test_exact_private_and_service_plan(self):
        result = self.plan()
        self.assertEqual(result["mode"], "READ_ONLY_PLAN_NO_MUTATIONS")
        self.assertEqual(result["private"]["radio"], "/0/1")
        self.assertEqual(result["private"]["personal_assistant"], "/0/2")
        self.assertEqual(result["private"]["pilot"], "/0/3")
        self.assertIn("move exact existing", result["private"]["old_pilot_alias"])
        self.assertTrue(result["pending_approval"])
        self.assertEqual(result["service"]["record_settings"]["hangupSave"], "yes")
        self.assertNotIn(self.owner, str(result))
        self.assertNotIn("synthetic", str(result))

    def test_refuse_wrong_owner_or_collision(self):
        self.rows["private"]["security"]["S1"]["whitelist"].append("0500000002")
        with self.assertRaises(ValueError):
            self.plan()
        self.rows["private"]["security"]["S1"]["whitelist"] = [self.owner]
        self.tree["10863"]["children"][mod.IDS["private"]]["children"] = {"new": {}}
        with self.assertRaises(ValueError):
            self.plan()

    def test_unknown_or_other_pilot_keeps_old_alias(self):
        for pilot in [False, None]:
            self.assertIn("preserve /9", self.plan(pilot)["private"]["old_pilot_alias"])

    def test_refuse_changed_public_service(self):
        self.rows["ad_alias"]["settings"]["goToPath"] = "/3"
        with self.assertRaises(ValueError):
            self.plan()


if __name__ == "__main__":
    unittest.main()
