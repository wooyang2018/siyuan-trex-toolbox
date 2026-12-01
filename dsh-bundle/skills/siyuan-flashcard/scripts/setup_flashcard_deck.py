#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""确保指定的思源闪卡牌组存在，输出牌组 ID，并在适用时同步更新 ~/.siyuan-wiki/config。

官方 MCP 没有闪卡工具。本脚本只调用内核：
  POST /api/riff/getRiffDecks
  POST /api/riff/createRiffDeck

兼容两种使用场景：
  1. 通用思源笔记模式（无 ~/.siyuan-wiki/config）：默认创建或复用 'study-cards'（或 --deck 指定名称），
     直接将牌组 ID 输出到 stdout，不要求先初始化 Wiki 配置。
  2. Wiki 知识库模式（存在 ~/.siyuan-wiki/config）：未显式指定 --deck 时默认使用 'wiki-cards'，
     并将 SIYUAN_FLASHCARD_DECK_ID 同步写回配置文件（除非传入 --no-write-config）。

地址和 Token 优先读环境变量 SIYUAN_API_URL、SIYUAN_TOKEN。
两者缺失时，若本机仍有 ~/.siyuan-sisyphus/config.json，则从当前 profile 读取。
绝不将 Token 打印到标准输出或错误输出。

退出码:
    0  牌组就绪，stdout 打印牌组 ID
    2  缺少地址或 Token，或列牌组失败
    3  牌组创建失败
"""

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request

DEFAULT_WIKI_CONFIG_PATH = os.path.expanduser("~/.siyuan-wiki/config")
LEGACY_CONFIG_PATH = os.path.expanduser("~/.siyuan-sisyphus/config.json")
WIKI_DECK_NAME = "wiki-cards"
GENERIC_DECK_NAME = "study-cards"
CONFIG_KEY = "SIYUAN_FLASHCARD_DECK_ID"


def read_wiki_config(config_path):
    """解析 ~/.siyuan-wiki/config 的 key="value" 行。"""
    config = {}
    if not os.path.exists(config_path):
        return config
    with open(config_path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            m = re.match(r'^([A-Z_]+)="(.*)"$', line)
            if m:
                config[m.group(1)] = m.group(2)
    return config


def write_deck_id_to_config(config_path, deck_id):
    """将 SIYUAN_FLASHCARD_DECK_ID 写入或更新到指定的配置文件。"""
    lines = []
    found = False

    if os.path.exists(config_path):
        with open(config_path, "r", encoding="utf-8") as f:
            for line in f:
                stripped = line.strip()
                if stripped.startswith(CONFIG_KEY + "="):
                    lines.append(f'{CONFIG_KEY}="{deck_id}"\n')
                    found = True
                else:
                    lines.append(line)

    if not found:
        if lines and not lines[-1].endswith("\n"):
            lines[-1] += "\n"
        lines.append(f'{CONFIG_KEY}="{deck_id}"\n')

    parent = os.path.dirname(os.path.abspath(config_path))
    if parent and not os.path.exists(parent):
        os.makedirs(parent, exist_ok=True)

    with open(config_path, "w", encoding="utf-8") as f:
        f.writelines(lines)


def api_base_and_token(legacy_config_path=LEGACY_CONFIG_PATH):
    """返回 (api_url, token)。Token 缺失时退出，且绝不打印 Token。"""
    url = os.environ.get("SIYUAN_API_URL", "").rstrip("/")
    token = os.environ.get("SIYUAN_TOKEN", "")

    if (not url or not token) and legacy_config_path and os.path.exists(legacy_config_path):
        with open(legacy_config_path, "r", encoding="utf-8") as f:
            config = json.load(f)
        profile = config["profiles"][config["currentProfile"]]
        url = url or profile.get("apiUrl", "").rstrip("/")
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
        with urllib.request.urlopen(req) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        print(f"Error: {path} rejected: HTTP {e.code}", file=sys.stderr)
        return None
    except urllib.error.URLError as e:
        reason = getattr(e, "reason", None) or "request failed"
        print(f"Error: {path} unreachable: {reason}", file=sys.stderr)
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
        help=(
            "Target deck name. Defaults to 'wiki-cards' when ~/.siyuan-wiki/config exists, "
            "otherwise 'study-cards'."
        ),
    )
    parser.add_argument(
        "--config",
        default=DEFAULT_WIKI_CONFIG_PATH,
        help="Path to optional siyuan-wiki config file (default: ~/.siyuan-wiki/config).",
    )
    parser.add_argument(
        "--write-config",
        action="store_true",
        help="Force writing SIYUAN_FLASHCARD_DECK_ID to --config even if the file does not exist yet.",
    )
    parser.add_argument(
        "--no-write-config",
        action="store_true",
        help="Do not update --config even if it exists.",
    )
    parser.add_argument(
        "--quiet",
        action="store_true",
        help="Suppress informational messages on stderr.",
    )
    return parser.parse_args(argv)


def resolve_deck_and_sync_policy(args):
    """返回 (deck_name, should_write_config)。"""
    config_exists = os.path.exists(args.config)
    if args.deck:
        deck_name = args.deck
        # 自定义牌组默认不覆盖 wiki-cards 的全局配置，除非显式传 --write-config
        should_write = bool(args.write_config) or (config_exists and deck_name == WIKI_DECK_NAME)
    else:
        deck_name = WIKI_DECK_NAME if config_exists else GENERIC_DECK_NAME
        should_write = bool(args.write_config) or config_exists

    if args.no_write_config:
        should_write = False
    return deck_name, should_write


def main(argv=None):
    args = parse_args(argv)
    deck_name, should_write = resolve_deck_and_sync_policy(args)

    if os.path.exists(args.config):
        read_wiki_config(args.config)

    api_url, token = api_base_and_token()
    decks = list_decks(api_url, token)
    matched = [d for d in decks if d.get("name") == deck_name]

    if len(matched) > 1:
        print(
            f"Warning: found {len(matched)} decks named '{deck_name}', "
            "using the one with the most cards.",
            file=sys.stderr,
        )
        matched.sort(key=lambda d: d.get("size", 0), reverse=True)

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

    if should_write:
        write_deck_id_to_config(args.config, deck_id)
        if not args.quiet:
            print(
                f"Updated {args.config}: {CONFIG_KEY} is set",
                file=sys.stderr,
            )

    print(deck_id)
    return 0


if __name__ == "__main__":
    sys.exit(main())
