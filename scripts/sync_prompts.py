#!/usr/bin/env python3
"""Sync prompts and tools data for「60秒AI研究室」(@ai60labtw) Free AI Prompt Hub.

Single source of truth:
  - Prompt text: tools/yt-comment-bot/rules.json (channels.zh.rules)
  - Episode & tools registry: scripts/episodes_meta.json

Outputs:
  - data/prompts.json
  - data/tools.json
  - data/prompts-data.js  (window.AI60_PROMPTS / window.AI60_TOOLS fallback)

Usage:
  python scripts/sync_prompts.py
  python scripts/sync_prompts.py --check
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
HUB_ROOT = SCRIPT_DIR.parent
META_PATH = SCRIPT_DIR / "episodes_meta.json"
DATA_DIR = HUB_ROOT / "data"
PROMPTS_JSON_PATH = DATA_DIR / "prompts.json"
TOOLS_JSON_PATH = DATA_DIR / "tools.json"
PROMPTS_JS_PATH = DATA_DIR / "prompts-data.js"

TW_TZ = timezone(timedelta(hours=8))

GREETING_PREFIXES = (
    "哈囉",
    "收到！",
    "收到!",
    "感謝留言",
    "祝你",
)

CTA_TRAILING_MARKERS = (
    "留言告訴我",
    "歡迎回我",
    "歡迎回來",
    "按讚收藏",
    "先收藏起來",
    "記得先收藏",
    "記得訂閱",
    "明天 18:00",
    "小提醒：",
    "小提醒:",
    "這 3 個裡面",
    "直接回覆我",
    "回我幫你",
    "回我數字",
    "寄出前記得",
    "用完記得",
    "生完貼進",
    "祝你",
    "🙌",
    "💪",
    "👇",
)

FORBIDDEN_PROMPT_PATTERNS = [
    (r"哈囉", "greeting wrapper '哈囉'"),
    (r"收到[！!]", "greeting wrapper '收到！'"),
    (r"感謝留言", "greeting wrapper '感謝留言'"),
    (r"祝你", "conversational farewell '祝你'"),
    (r"按讚收藏", "social CTA '按讚收藏'"),
    (r"留言告訴我", "social CTA '留言告訴我'"),
    (r"歡迎回我", "social CTA '歡迎回我'"),
    (r"明天\s*18:00", "schedule CTA '明天 18:00'"),
    (r"記得訂閱", "social CTA '記得訂閱'"),
    (r"[🙌💪👇]", "conversational emoji"),
    (r"https?://", "URL inside prompt_text"),
    (r"\bwww\.", "www URL inside prompt_text"),
    (r"\byoutu\.be\b", "short URL inside prompt_text"),
    (r"\bbit\.ly\b", "short URL inside prompt_text"),
]

REQUIRED_EPISODE_FIELDS = (
    "ep",
    "ep_num",
    "rule_name",
    "video_id",
    "youtube_url",
    "publish_at",
    "category",
    "secondary_categories",
    "title",
    "summary",
    "keywords",
    "tools_used",
    "prompt_title",
    "prompt_text",
    "usage_tip",
)

REQUIRED_TOOL_FIELDS = (
    "id",
    "name",
    "maker",
    "category",
    "free_tier",
    "best_for",
    "episodes",
    "url",
    "affiliate_url",
    "is_affiliate",
)


def load_json(path: Path) -> Any:
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    path.write_text(text, encoding="utf-8", newline="\n")


def js_safe_json(payload: Any) -> str:
    """Serialize JSON safely for inclusion inside a <script>-loaded .js file."""
    raw = json.dumps(payload, ensure_ascii=False, indent=2)
    return raw.replace("</", "<\\/")


def extract_reply_prompt(raw: str, mode: str = "auto") -> str:
    """Extract clean, directly copy-pasteable prompt text from a rules.json reply."""
    text = raw.replace("\r\n", "\n").strip()

    if mode == "quoted_only":
        matches = re.findall(r"「([\s\S]+?)」", text)
        if not matches:
            raise ValueError(f"mode='quoted_only' found no 「...」 block in reply: {text[:60]!r}")
        # Prefer the longest quoted block (the actual prompt, not short inline quotes)
        return max(matches, key=len).strip()

    if mode == "auto":
        # Pattern A: standalone quoted prompt block starting on a new line after greeting line.
        match = re.search(r"(?:^|\n)「([\s\S]+?)」(?=\s*(?:\n|$))", text)
        if match:
            return match.group(1).strip()

        # Pattern B: structured multi-line card (e.g. EP10 cheat sheet / EP15 Google 3-pack).
        lines = [line.strip() for line in text.split("\n") if line.strip()]
        if lines and (
            lines[0].startswith(GREETING_PREFIXES)
            or lines[0].endswith(("：", ":"))
        ):
            lines = lines[1:]

        while lines and any(marker in lines[-1] for marker in CTA_TRAILING_MARKERS):
            lines.pop()

        cleaned = "\n".join(lines).strip()
        if not cleaned:
            raise ValueError(f"Extraction yielded empty prompt from reply: {text[:60]!r}")
        return cleaned

    raise ValueError(f"Unsupported extraction mode: {mode!r}")


def build_prompt_text(rule: dict[str, Any], ep_meta: dict[str, Any]) -> str:
    replies = rule.get("replies") or []
    if not replies:
        raise ValueError(f"Rule {rule.get('name')} has no replies in rules.json")

    sections = ep_meta.get("prompt_sections") or [{"reply_index": 0, "mode": "auto"}]
    rendered_parts: list[str] = []

    for section in sections:
        idx = int(section.get("reply_index", 0))
        mode = str(section.get("mode", "auto"))
        heading = section.get("heading")
        if idx < 0 or idx >= len(replies):
            raise IndexError(
                f"Rule {rule.get('name')} reply_index={idx} out of range (len={len(replies)})"
            )
        part = extract_reply_prompt(replies[idx], mode=mode)
        if heading:
            rendered_parts.append(f"{heading}\n{part}")
        else:
            rendered_parts.append(part)

    return "\n\n".join(rendered_parts).strip()


def resolve_rules_path(meta: dict[str, Any], override: str | None) -> Path:
    if override:
        return Path(override).resolve()
    rel = meta.get("rules_source")
    if not rel:
        raise ValueError("episodes_meta.json missing 'rules_source'")
    return (SCRIPT_DIR / rel).resolve()


def generate_all(
    rules_override: str | None = None,
    include_upcoming: bool = False,
    published_ids: set[str] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    meta = load_json(META_PATH)
    rules_path = resolve_rules_path(meta, rules_override)
    if not rules_path.is_file():
        raise FileNotFoundError(f"rules.json not found at {rules_path}")

    rules_doc = load_json(rules_path)
    zh_rules = rules_doc.get("channels", {}).get("zh", {}).get("rules", [])
    rules_by_name = {r["name"]: r for r in zh_rules if "name" in r}

    playlist_keys = {p["key"] for p in meta["playlists"]}
    now_tw = datetime.now(TW_TZ)
    episodes_out: list[dict[str, Any]] = []

    for ep_meta in sorted(meta["episodes"], key=lambda item: item["ep_num"]):
        video_id = ep_meta["video_id"]
        if published_ids is not None:
            if video_id not in published_ids:
                continue
        elif not include_upcoming:
            pub_dt = datetime.fromisoformat(str(ep_meta["publish_at"]))
            if pub_dt > now_tw:
                continue

        rule_name = ep_meta["rule_name"]
        if rule_name not in rules_by_name:
            raise KeyError(f"Rule {rule_name!r} not found in {rules_path}")

        rule = rules_by_name[rule_name]
        rule_vids = rule.get("video_ids") or []
        if rule_vids and video_id not in rule_vids:
            raise ValueError(
                f"Video ID mismatch for {rule_name}: meta has {video_id!r}, rules.json has {rule_vids!r}"
            )

        category = ep_meta["category"]
        secondary = list(ep_meta.get("secondary_categories", []))
        if category not in playlist_keys:
            raise ValueError(f"{ep_meta['ep']} has unknown category {category!r}")
        for sec in secondary:
            if sec not in playlist_keys:
                raise ValueError(f"{ep_meta['ep']} has unknown secondary_category {sec!r}")

        prompt_text = build_prompt_text(rule, ep_meta)

        episodes_out.append(
            {
                "ep": ep_meta["ep"],
                "ep_num": ep_meta["ep_num"],
                "rule_name": rule_name,
                "video_id": video_id,
                "youtube_url": f"https://www.youtube.com/shorts/{video_id}",
                "publish_at": ep_meta["publish_at"],
                "category": category,
                "secondary_categories": secondary,
                "title": ep_meta["title"],
                "summary": ep_meta["summary"],
                "keywords": ep_meta["keywords"],
                "tools_used": ep_meta["tools_used"],
                "prompt_title": ep_meta["prompt_title"],
                "prompt_text": prompt_text,
                "usage_tip": ep_meta["usage_tip"],
            }
        )

    generated_at = now_tw.replace(microsecond=0).isoformat()
    channel_out = dict(meta["channel"])
    channel_out["schedule_note"] = "每集影片上架後自動同步公開該集指令，點擊「複製指令」即可完整複製原文。"
    prompts_payload: dict[str, Any] = {
        "generated_at": generated_at,
        "channel": channel_out,
        "playlists": meta["playlists"],
        "episodes": episodes_out,
    }

    published_ep_codes = {ep["ep"] for ep in episodes_out}
    tools_catalog = meta["tools_catalog"]
    filtered_tools: list[dict[str, Any]] = []
    for tool in tools_catalog["tools"]:
        ep_refs = [ref for ref in tool.get("episodes", []) if ref in published_ep_codes]
        if not ep_refs:
            continue
        t_copy = dict(tool)
        t_copy["episodes"] = ep_refs
        filtered_tools.append(t_copy)

    tools_payload: dict[str, Any] = {
        "disclosure": tools_catalog["disclosure"],
        "tools": filtered_tools,
    }

    write_json(PROMPTS_JSON_PATH, prompts_payload)
    write_json(TOOLS_JSON_PATH, tools_payload)

    js_content = (
        "/* Auto-generated by scripts/sync_prompts.py — do not edit manually. */\n"
        f"window.AI60_PROMPTS = {js_safe_json(prompts_payload)};\n"
        f"window.AI60_TOOLS = {js_safe_json(tools_payload)};\n"
    )
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    PROMPTS_JS_PATH.write_text(js_content, encoding="utf-8", newline="\n")

    return prompts_payload, tools_payload


def validate_outputs(
    rules_override: str | None = None,
    include_upcoming: bool = False,
) -> list[str]:
    errors: list[str] = []

    for path in (META_PATH, PROMPTS_JSON_PATH, TOOLS_JSON_PATH, PROMPTS_JS_PATH):
        if not path.is_file():
            errors.append(f"Missing required file: {path}")
    if errors:
        return errors

    try:
        meta = load_json(META_PATH)
        prompts_doc = load_json(PROMPTS_JSON_PATH)
        tools_doc = load_json(TOOLS_JSON_PATH)
    except json.JSONDecodeError as exc:
        return [f"JSON parse error: {exc}"]

    # 1. Validate prompts.json top-level contract
    for key in ("generated_at", "channel", "playlists", "episodes"):
        if key not in prompts_doc:
            errors.append(f"prompts.json missing top-level key {key!r}")

    channel = prompts_doc.get("channel", {})
    for key in ("name", "handle", "url", "tagline", "schedule_note"):
        if not isinstance(channel.get(key), str) or not channel[key].strip():
            errors.append(f"prompts.json channel.{key} must be a non-empty string")

    playlists = prompts_doc.get("playlists", [])
    if len(playlists) < 3:
        errors.append(f"Expected at least 3 playlists, found {len(playlists)}")
    playlist_keys: set[str] = set()
    for pl in playlists:
        for key in ("id", "key", "title", "description", "url"):
            if not isinstance(pl.get(key), str) or not pl[key].strip():
                errors.append(f"Playlist {pl!r} missing non-empty {key!r}")
        if pl.get("id") and pl.get("url") != f"https://www.youtube.com/playlist?list={pl['id']}":
            errors.append(f"Playlist {pl.get('key')} url does not match id {pl.get('id')}")
        if pl.get("key"):
            playlist_keys.add(pl["key"])

    # 2. Validate episodes count & per-episode fields (published-only by default)
    episodes = prompts_doc.get("episodes", [])
    if len(episodes) < 1:
        errors.append("Expected at least 1 published episode, found 0")

    now_tw = datetime.now(TW_TZ)
    seen_eps: set[str] = set()
    seen_vids: set[str] = set()
    seen_rules: set[str] = set()
    prev_num = 0

    for idx, ep in enumerate(episodes, start=1):
        ep_label = ep.get("ep", f"index {idx}")
        for field in REQUIRED_EPISODE_FIELDS:
            if field not in ep:
                errors.append(f"{ep_label} missing required field {field!r}")

        ep_num = ep.get("ep_num")
        if not isinstance(ep_num, int) or ep_num <= prev_num:
            errors.append(f"{ep_label} ep_num must strictly increase (got {ep_num!r} after {prev_num})")
        else:
            prev_num = ep_num

        if ep.get("ep") in seen_eps:
            errors.append(f"Duplicate ep code: {ep.get('ep')!r}")
        seen_eps.add(str(ep.get("ep")))

        vid = ep.get("video_id", "")
        if not vid or vid in seen_vids:
            errors.append(f"{ep_label} has empty or duplicate video_id {vid!r}")
        seen_vids.add(vid)

        expected_url = f"https://www.youtube.com/shorts/{vid}"
        if ep.get("youtube_url") != expected_url:
            errors.append(f"{ep_label} youtube_url mismatch: {ep.get('youtube_url')!r} != {expected_url!r}")

        rname = ep.get("rule_name", "")
        if not rname or rname in seen_rules:
            errors.append(f"{ep_label} has empty or duplicate rule_name {rname!r}")
        seen_rules.add(rname)

        try:
            dt = datetime.fromisoformat(str(ep.get("publish_at", "")))
            if dt.tzinfo is None:
                errors.append(f"{ep_label} publish_at must include timezone offset")
            elif not include_upcoming and dt > now_tw:
                errors.append(f"{ep_label} is scheduled in the future ({ep.get('publish_at')}) and must not be published yet")
        except ValueError:
            errors.append(f"{ep_label} invalid ISO publish_at: {ep.get('publish_at')!r}")

        cat = ep.get("category")
        if cat not in playlist_keys:
            errors.append(f"{ep_label} broken playlist category key: {cat!r}")
        sec_cats = ep.get("secondary_categories")
        if not isinstance(sec_cats, list):
            errors.append(f"{ep_label} secondary_categories must be a list")
        else:
            for sc in sec_cats:
                if sc not in playlist_keys:
                    errors.append(f"{ep_label} broken secondary_category key: {sc!r}")

        kws = ep.get("keywords")
        if not isinstance(kws, list) or not (1 <= len(kws) <= 2):
            errors.append(f"{ep_label} keywords must be an array of 1-2 short display keywords")

        tools_used = ep.get("tools_used")
        if not isinstance(tools_used, list) or len(tools_used) < 1:
            errors.append(f"{ep_label} tools_used must be a non-empty list")

        prompt_text = ep.get("prompt_text", "")
        if not isinstance(prompt_text, str) or len(prompt_text.strip()) < 20:
            errors.append(f"{ep_label} prompt_text is empty or too short")
        else:
            for pattern, reason in FORBIDDEN_PROMPT_PATTERNS:
                if re.search(pattern, prompt_text, flags=re.IGNORECASE):
                    errors.append(f"{ep_label} prompt_text contains forbidden {reason}")

    # 3. Cross-check against rules.json when present (optional if copied standalone)
    rules_path = resolve_rules_path(meta, rules_override)
    if rules_path.is_file():
        rules_doc = load_json(rules_path)
        zh_rules = {
            r["name"]: r for r in rules_doc.get("channels", {}).get("zh", {}).get("rules", [])
        }
        for ep in episodes:
            rname = ep.get("rule_name")
            if rname not in zh_rules:
                errors.append(f"{ep.get('ep')} rule_name {rname!r} missing from rules.json")
            else:
                rule_vids = zh_rules[rname].get("video_ids") or []
                if rule_vids and ep.get("video_id") not in rule_vids:
                    errors.append(
                        f"{ep.get('ep')} video_id {ep.get('video_id')!r} not in rules.json {rule_vids!r}"
                    )

    # 4. Validate tools.json
    disclosure = tools_doc.get("disclosure", "")
    if not isinstance(disclosure, str) or len(disclosure.strip()) < 20:
        errors.append("tools.json disclosure must be a clear Traditional Chinese compliance statement")

    tools_list = tools_doc.get("tools", [])
    if not isinstance(tools_list, list) or not (1 <= len(tools_list) <= 20):
        errors.append(f"tools.json tools should contain 1+ tools, found {len(tools_list) if isinstance(tools_list, list) else 'invalid'}")
    else:
        seen_tool_ids: set[str] = set()
        for tool in tools_list:
            tid = tool.get("id", "<missing>")
            for field in REQUIRED_TOOL_FIELDS:
                if field not in tool:
                    errors.append(f"Tool {tid!r} missing required field {field!r}")
            if tid in seen_tool_ids:
                errors.append(f"Duplicate tool id: {tid!r}")
            seen_tool_ids.add(tid)
            url = tool.get("url", "")
            if not isinstance(url, str) or not url.startswith("https://"):
                errors.append(f"Tool {tid!r} url must start with https:// (got {url!r})")
            aff_url = tool.get("affiliate_url")
            is_aff = tool.get("is_affiliate")
            if not isinstance(is_aff, bool):
                errors.append(f"Tool {tid!r} is_affiliate must be boolean")
            if aff_url is not None and (not isinstance(aff_url, str) or not aff_url.startswith("https://")):
                errors.append(f"Tool {tid!r} affiliate_url must be null or https:// URL")
            if is_aff and not aff_url:
                errors.append(f"Tool {tid!r} has is_affiliate=true but affiliate_url is empty")
            for ref_ep in tool.get("episodes", []):
                if ref_ep not in seen_eps:
                    errors.append(f"Tool {tid!r} references unknown episode {ref_ep!r}")

    # 5. Validate prompts-data.js syntax and exact parity with JSON files
    js_text = PROMPTS_JS_PATH.read_text(encoding="utf-8")
    p_match = re.search(
        r"window\.AI60_PROMPTS\s*=\s*(\{[\s\S]*?\});\s*\nwindow\.AI60_TOOLS\s*=\s*(\{[\s\S]*?\});\s*$",
        js_text,
    )
    if not p_match:
        errors.append(
            "prompts-data.js does not match expected 'window.AI60_PROMPTS = ...; window.AI60_TOOLS = ...;' format"
        )
    else:
        try:
            js_prompts = json.loads(p_match.group(1).replace("<\\/", "</"))
            js_tools = json.loads(p_match.group(2).replace("<\\/", "</"))
            if js_prompts != prompts_doc:
                errors.append("prompts-data.js window.AI60_PROMPTS is out of sync with data/prompts.json")
            if js_tools != tools_doc:
                errors.append("prompts-data.js window.AI60_TOOLS is out of sync with data/tools.json")
        except json.JSONDecodeError as exc:
            errors.append(f"prompts-data.js embedded JSON invalid: {exc}")

    node_bin = shutil.which("node")
    if node_bin:
        proc = subprocess.run(
            [node_bin, "--check", str(PROMPTS_JS_PATH)],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            errors.append(f"node --check failed on prompts-data.js: {proc.stderr.strip()}")

    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Sync & validate 60秒AI研究室 Free AI Prompt Hub data files."
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Validate existing generated data files without rewriting them.",
    )
    parser.add_argument(
        "--rules",
        default=None,
        help="Optional override path to yt-comment-bot/rules.json.",
    )
    parser.add_argument(
        "--include-upcoming",
        action="store_true",
        help="Include future scheduled episodes (default: published episodes only).",
    )
    parser.add_argument(
        "--published-ids",
        default=None,
        help="Optional comma-separated YouTube video IDs confirmed public via API.",
    )
    args = parser.parse_args(argv)

    pub_id_set = None
    if args.published_ids is not None:
        pub_id_set = {x.strip() for x in args.published_ids.split(",") if x.strip()}

    if args.check:
        errors = validate_outputs(args.rules, include_upcoming=args.include_upcoming)
        if errors:
            print(f"[FAIL] Validation found {len(errors)} issue(s):", file=sys.stderr)
            for err in errors:
                print(f"  - {err}", file=sys.stderr)
            return 1
        prompts_doc = load_json(PROMPTS_JSON_PATH)
        tools_doc = load_json(TOOLS_JSON_PATH)
        print(
            "[OK] Validation passed: "
            f"{len(prompts_doc['episodes'])} published episodes, "
            f"{len(prompts_doc['playlists'])} playlists, "
            f"{len(tools_doc['tools'])} tools, "
            "clean copy-pasteable prompts, valid JSON & JS."
        )
        return 0

    prompts_doc, tools_doc = generate_all(
        args.rules,
        include_upcoming=args.include_upcoming,
        published_ids=pub_id_set,
    )
    errors = validate_outputs(args.rules, include_upcoming=args.include_upcoming or (pub_id_set is not None))
    if errors:
        print(f"[FAIL] Generated data failed post-sync checks ({len(errors)} issue(s)):", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print(
        "[OK] Synced & verified: "
        f"{len(prompts_doc['episodes'])} episodes -> {PROMPTS_JSON_PATH.name}, "
        f"{len(tools_doc['tools'])} tools -> {TOOLS_JSON_PATH.name}, "
        f"fallback bundle -> {PROMPTS_JS_PATH.name}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
