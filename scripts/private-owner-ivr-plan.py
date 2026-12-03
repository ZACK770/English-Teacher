#!/usr/bin/env python3
"""GET-only staging preflight, never applies a native move, upload or edit.

Read the provider credential from stdin (not arguments, output or a repo file).
The Cloudflare token, if configured, is used only for GET Worker settings;
no values or numbers are emitted. This script is intentionally not an applier.
"""

from __future__ import annotations

import argparse
import json
import os
import pathlib
import re
import sys
import tomllib
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
PBX = "https://api.tlivr.com/ivrFilesApi.php"
IDS = {
    "root": "10863",
    "private": "14142",
    "radio": "17784",
    "router": "12238",
    "ad_alias": "12239",
    "pilot_alias": "17511",
    "pilot": "17502",
    "service": "10996",
}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def norm(v):
    digits = re.sub(r"\D", "", str(v))
    return "0" + digits[3:] if digits.startswith("972") else digits


def active(row):
    return str(row.get("trash")) == "0" and str(row.get("disabled")) == "0"


def rule_list(sec):
    return list(sec.values()) if isinstance(sec, dict) else sec or []


def verified_whitelist(row, owner):
    rules = rule_list(row.get("security"))
    if len(rules) != 1:
        return False
    r = rules[0]
    phones = [norm(p) for p in re.findall(r"(?:\+?972|0)\d{7,10}", str(r.get("whitelist", "")))]
    return (
        r.get("securityType") == "whitelist"
        and phones == [norm(owner)]
        and not r.get("whitelistTemplate")
        and not r.get("foreignAllowed")
        and r.get("securityYes") == "enter"
        and r.get("securityNone") == "back"
    )


def build_plan(tree, rows, owner, pilot_owner_only):
    by_name = rows
    children = tree["10863"]["children"]

    def require(condition, message):
        if not condition:
            raise ValueError(message)

    for name, numeric in IDS.items():
        require(
            str(by_name[name].get("id")) == numeric and active(by_name[name]),
            "exact active route changed: " + name,
        )
    require(
        by_name["root"]["type"] == "menu"
        and str(by_name["root"]["settings"].get("maxDigits")) == "1",
        "root no longer one digit",
    )
    require(
        by_name["private"]["type"] == "stream" and by_name["private"]["settings"].get("streamId"),
        "private stream no longer matches",
    )
    require(
        verified_whitelist(by_name["private"], owner),
        "private root whitelist not sole verified owner / fail-closed",
    )
    require(
        not children[IDS["private"]].get("children"),
        "private subtree already has children: recalculate free keys, do not overwrite",
    )
    require(
        by_name["radio"]["type"] == "audioPlayer"
        and str(by_name["radio"].get("belowExtension")) == IDS["root"]
        and str(by_name["radio"].get("extension")) == "14",
        "radio source differs",
    )
    require(
        by_name["router"]["type"] == "stream" and str(by_name["router"].get("extension")) == "7",
        "shared router differs",
    )
    require(
        by_name["ad_alias"]["type"] == "goTo"
        and by_name["ad_alias"]["settings"].get("goToPath") == "/50",
        "public ad alias differs",
    )
    require(
        by_name["pilot_alias"]["type"] == "goTo"
        and by_name["pilot_alias"]["settings"].get("goToPath") == "/888",
        "pilot alias differs",
    )
    require(
        by_name["pilot"]["type"] == "stream" and str(by_name["pilot"].get("extension")) == "888",
        "pilot stream differs",
    )
    require(
        by_name["service"]["type"] == "api"
        and not children[IDS["service"]].get("children")
        and urllib.parse.urlsplit(by_name["service"]["settings"].get("url", "")).path
        == "/v1/technoline/ivr/service",
        "service source differs",
    )
    return {
        "mode": "READ_ONLY_PLAN_NO_MUTATIONS",
        "owner_whitelist": "verified sole configured owner (number suppressed)",
        "pending_approval": True,
        "private": {
            "menu": "/0",
            "radio": "/0/1",
            "personal_assistant": "/0/2",
            "pilot": "/0/3",
            "back": "/0/0",
            "pilot_deployed_owner_only": pilot_owner_only,
            "old_pilot_alias": "move exact existing /9 ID into /0/3"
            if pilot_owner_only is True
            else "preserve /9; clone owner-private shortcut only after approval",
            "operations_after_separate_approval": [
                (
                    "Snapshot exact root/private/radio/pilot alias/stream settings and file "
                    "IDs privately (0600); no customer recording export."
                ),
                (
                    "Apply existing verified sole-owner whitelist to /14 and read it back "
                    "BEFORE moving the archive."
                ),
                (
                    "Create /0/2 stream with /0 existing stream settings; explicit same "
                    "whitelist. Create /0/0 goTo / with same whitelist."
                ),
                (
                    "Move exact /14 ID under /0, rename its digit to 1 (preserve audioPlayer, "
                    "settings and all file IDs); read back sole active /0/1 and whitelist."
                ),
                (
                    "Apply whitelist to /9 then move same ID under /0, rename digit to 3; "
                    "preserve /888 stream and target"
                    if pilot_owner_only is True
                    else "Create separately guarded /0/3 goTo /888, retain /9."
                ),
                (
                    "Convert same /0 ID to one-digit native menu only when all guarded "
                    "children and approved selected greeting are ready; retain existing "
                    "whitelist and unselected stored files."
                ),
                (
                    "Verify no root /14 (or /9 if moved), exact child "
                    "IDs/types/paths/whitelist, original streams/settings and unchanged "
                    "/7,/8,/50,/888."
                ),
            ],
        },
        "service": {
            "menu": "/4",
            "record": "/4/1",
            "virtual_agent": "/4/2",
            "back": "/4/0",
            "record_settings": {
                "confirm": "no",
                "max": "60",
                "hangupSave": "yes",
                "target": "here",
                "fileNameType": "auto",
                "recSendEmail": "no",
            },
            "operations_after_separate_approval": [
                (
                    "Private exact /4 snapshot (including callback auth settings without "
                    "printing); zero child preflight."
                ),
                (
                    "Create /4/1 native record, /4/0 goTo /, /4/2 API copying existing "
                    "authenticated service callback settings; do not infer HTTP failure "
                    "target from endGoTo."
                ),
                (
                    "Deploy separately approved /4/2 Worker adapter first; it must validate "
                    "authenticated actual /4/2 path and preserve /7."
                ),
                (
                    "Obtain approved exact local menu/record greeting files, then change same "
                    "/4 ID API→menu last; read back all children before exposing menu."
                ),
                (
                    "Design staff reconciliation for native provider voicemail; no automatic "
                    "email or outbound action, no claim native recording creates CRM case."
                ),
            ],
        },
        "protected_unchanged": [
            "/7 shared stream",
            "/8 public ad alias",
            "/50 public ad",
            "/888 pilot stream",
            "/2 public key0 back to /",
            "campaigns and existing recordings",
        ],
    }


def get_provider(key, action, params):
    # An allowlist of reads, intentionally not any generic management request.
    if action not in ("foldersList", "folderSettings"):
        raise ValueError("read operation only")
    url = PBX + "?" + urllib.parse.urlencode({"apiKey": key, "action": action, **params})
    with urllib.request.build_opener(NoRedirect()).open(url, timeout=20) as r:
        return json.load(r)


def pilot_owner_only():
    token = os.environ.get("CLOUDFLARE_API_TOKEN")
    if not token:
        return None
    cfg = tomllib.loads((ROOT / "cloudflare/wrangler.pbx-pilot.toml").read_text())
    url = (
        "https://api.cloudflare.com/client/v4/accounts/"
        + cfg["account_id"]
        + "/workers/scripts/"
        + cfg["name"]
        + "/settings"
    )
    req = urllib.request.Request(url, headers={"Authorization": "Bearer " + token})
    try:
        with urllib.request.build_opener(NoRedirect()).open(req, timeout=20) as r:
            data = json.load(r)
        if not data.get("success"):
            return None
        bindings = {b.get("name"): b for b in data.get("result", {}).get("bindings", [])}
        if bindings.get("PBX_CASCADE_PILOT", {}).get("text") != "1":
            return None
        # Any configured QA binding is conservative: preserve alias rather than
        # inspecting other testers' numbers or exposing secret values.
        return not any(
            name in bindings for name in ("PBX_PILOT_ALLOWED_CALLERS", "QA_PHONE_TRIAL_CALLER")
        )
    except Exception:
        return None


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.parse_args()
    key = sys.stdin.readline().strip()
    if not re.fullmatch(r"[A-Fa-f0-9]{14}", key):
        raise SystemExit("missing authorized provider key on stdin")
    owner = re.search(
        r'CH14_OWNER_PHONE\s*=\s*"(\d+)"', (ROOT / "cloudflare/src/pbx.ts").read_text()
    )
    if not owner:
        raise SystemExit("verified owner config missing")
    try:
        tree = get_provider(key, "foldersList", {})
        rows = {
            name: get_provider(key, "folderSettings", {"extensionId": id})
            for name, id in IDS.items()
        }
        out = build_plan(tree, rows, owner.group(1), pilot_owner_only())
        print(json.dumps(out, ensure_ascii=False, indent=2))
    except ValueError as e:
        raise SystemExit("Preflight stopped: " + str(e)) from None
    except Exception as e:
        raise SystemExit("Preflight stopped: " + type(e).__name__) from None


if __name__ == "__main__":
    main()
