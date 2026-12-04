#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""确保指定的思源闪卡牌组存在，并输出牌组 ID。

官方 MCP 没有闪卡工具。本脚本只调用内核：
  POST /api/riff/getRiffDecks
  POST /api/riff/createRiffDeck

默认牌组名 'study-cards'；知识库页面由调用方显式传 --deck wiki-cards。
脚本不读写任何本地配置文件。

地址和 Token 优先读环境变量 SIYUAN_API_URL、SIYUAN_TOKEN。
两者缺失时，若本机仍有 ~/.siyuan-sisyphus/config.json，则从当前 profile 读取。
绝不将 Token 打印到标准输出或错误输出。

退出码:
    0  牌组就绪，stdout 打印牌组 ID
    2  缺少地址或 Token、旧配置不可读、列牌组失败或超时，或存在多个同名牌组
    3  牌组创建失败
"""

import argparse
import json
import os
import socket
import sys
import urllib.error
import urllib.request

LEGACY_CONFIG_PATH = os.path.expanduser("~/.siyuan-sisyphus/config.json")
GENERIC_DECK_NAME = "study-cards"
REQUEST_TIMEOUT_SECONDS = 10


def api_base_and_token(legacy_config_path=LEGACY_CONFIG_PATH):
    """返回 (api_url, token)。Token 缺失时退出，且绝不打印 Token。"""
    url = os.environ.get("SIYUAN_API_URL", "").rstrip("/")
    token = os.environ.get("SIYUAN_TOKEN", "")

    if (not url or not token) and legacy_config_path and os.path.exists(legacy_config_path):
        try:
            with open(legacy_config_path, "r", encoding="utf-8") as f:
                config = json.load(f)
            profile = config["profiles"][config["currentProfile"]]
        except (OSError, ValueError, KeyError, TypeError):
            print(
                f"Error: legacy config at {legacy_config_path} is unreadable; "
                "set SIYUAN_TOKEN (and optionally SIYUAN_API_URL) instead.",
                file=sys.stderr,
            )
            sys.exit(2)
        url = url or str(profile.get("apiUrl", "")).rstrip("/")
        token = token or profile.get("token", "")

    if not url:
        url = "http://127.0.0.1:6806"
    if not token:
        print(
            "Error: set SIYUAN_TOKEN (and optionally SIYUAN_API_URL).",
            file=sys.stderr,
        )
        sys.exit(2)
    return url, token


def post_json(api_url, token, path, body):
    """POST JSON。错误信息只含接口名和思源返回的 msg，不含 Token。"""
    payload = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        f"{api_url}{path}",
        data=payload,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Token {token}",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT_SECONDS) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        print(f"Error: {path} rejected: HTTP {e.code}", file=sys.stderr)
        return None
    except urllib.error.URLError as e:
        reason = getattr(e, "reason", None) or "request failed"
        print(f"Error: {path} unreachable: {reason}", file=sys.stderr)
        return None
    except (socket.timeout, TimeoutError):
        print(
            f"Error: {path} timed out after {REQUEST_TIMEOUT_SECONDS}s; is SiYuan running?",
            file=sys.stderr,
        )
        return None
    except ValueError:
        print(f"Error: {path} returned a non-JSON response", file=sys.stderr)
        return None


def list_decks(api_url, token):
    result = post_json(api_url, token, "/api/riff/getRiffDecks", {})
    if result is None:
        sys.exit(2)
    if result.get("code") != 0:
        print(
            f"Error: getRiffDecks failed: {result.get('msg', 'unknown error')}",
            file=sys.stderr,
        )
        sys.exit(2)
    data = result.get("data") or []
    if isinstance(data, dict):
        data = data.get("decks", [])
    if not isinstance(data, list):
        print("Error: getRiffDecks returned an unexpected payload", file=sys.stderr)
        sys.exit(2)
    return data


def create_deck(api_url, token, deck_name):
    result = post_json(api_url, token, "/api/riff/createRiffDeck", {"name": deck_name})
    if result is None:
        sys.exit(3)
    if result.get("code") != 0:
        print(
            f"Error: createRiffDeck failed: {result.get('msg', 'unknown error')}",
            file=sys.stderr,
        )
        sys.exit(3)
    data = result.get("data") or {}
    deck_id = data.get("id") if isinstance(data, dict) else None
    if not deck_id:
        print("Error: createRiffDeck returned no deck id", file=sys.stderr)
        sys.exit(3)
    return deck_id


def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        description="Ensure a SiYuan flashcard deck exists and print its deck ID."
    )
    parser.add_argument(
        "--deck",
        default=None,
        help="Target deck name. Defaults to 'study-cards'.",
    )
    parser.add_argument(
        "--quiet",
        action="store_true",
        help="Suppress informational messages on stderr.",
    )
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    deck_name = (args.deck or GENERIC_DECK_NAME).strip()
    if not deck_name:
        print("Error: deck name must not be empty.", file=sys.stderr)
        return 2

    api_url, token = api_base_and_token()
    decks = list_decks(api_url, token)
    matched = [d for d in decks if d.get("name") == deck_name]

    if len(matched) > 1:
        # 同名牌组无法判断用户要哪个；静默择一会把卡片注册进错误的牌组。
        print(
            f"Error: found {len(matched)} decks named '{deck_name}'. "
            "Rename duplicates in SiYuan or pass a unique --deck name. Candidates:",
            file=sys.stderr,
        )
        for d in matched:
            print(f"  {d.get('id')} ({d.get('size', 0)} cards)", file=sys.stderr)
        return 2

    if matched:
        deck_id = matched[0]["id"]
        card_count = matched[0].get("size", 0)
        if not args.quiet:
            print(
                f"Found existing '{deck_name}' deck: {deck_id} ({card_count} cards)",
                file=sys.stderr,
            )
    else:
        deck_id = create_deck(api_url, token, deck_name)
        if not args.quiet:
            print(f"Created '{deck_name}' deck: {deck_id}", file=sys.stderr)

    print(deck_id)
    return 0


if __name__ == "__main__":
    sys.exit(main())
