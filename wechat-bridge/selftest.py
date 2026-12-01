#!/usr/bin/env python3
"""Self-test of WeChat-bridge pure functions (no network / no credentials)."""
import base64, hashlib, json, os, sys, tempfile
from pathlib import Path

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))

import ilink, wxcrypto, daemon, fastlane

ok = []
def check(name, cond):
    ok.append((name, bool(cond)))
    print(("PASS  " if cond else "FAIL  ") + name)

# 1. AES-128-ECB encrypt/decrypt roundtrip (4 key formats)
key = os.urandom(16)
raw = b"hello wechat bridge \x00\x01\x02" + b"x" * 11  # 32 bytes, no pad needed edge
ct = wxcrypto.aes_ecb_encrypt(raw, key)
check("AES ECB roundtrip", wxcrypto.aes_ecb_decrypt(ct, key) == raw)

# pkcs7 padding correctness
raw2 = b"abc"
ct2 = wxcrypto.aes_ecb_encrypt(raw2, key)
check("AES ECB pkcs7 roundtrip", wxcrypto.aes_ecb_decrypt(ct2, key) == raw2)

# 2. parse_aes_key variants
check("parse raw16", wxcrypto.parse_aes_key(key) == key)
hexkey = key.hex()
check("parse hex32", wxcrypto.parse_aes_key(hexkey) == key)
b64key = base64.b64encode(key).decode()
check("parse base64(16)", wxcrypto.parse_aes_key(b64key) == key)
b64hex = base64.b64encode(hexkey.encode()).decode()
check("parse base64(hex32)", wxcrypto.parse_aes_key(b64hex) == key)

# 3. extract_text
msg = {"item_list": [
    {"type": 1, "text_item": {"text": "hello"}},
    {"type": 3, "voice_item": {"text": " transcribed"}},
]}
kind, text = ilink.extract_text(msg)
check("extract_text voice transcript", "transcribed" in text and kind == "voice")

# 4. build_text_message shape
m = ilink.build_text_message("u1", "tok", "hi")
check("build_text_message", m["to_user_id"] == "u1" and m["context_token"] == "tok"
      and m["item_list"][0]["text_item"]["text"] == "hi")

# 5. chunk_text boundary
chunks = daemon.chunk_text("a" * 4500)
check("chunk_text 2000 boundary", len(chunks) == 3 and all(len(c) <= 2000 for c in chunks))

# 6. fastlane routing heuristics
check("is_complex short", fastlane.is_complex_heuristic("水的化学式是什么") is False)
check("is_complex keyword", fastlane.is_complex_heuristic("帮我查一下天气") is True)
check("is_complex long", fastlane.is_complex_heuristic("x" * 130) is True)
check("normalize q", fastlane._norm("水 的，化学式？") == "水的化学式")

# 7. openai body construction (no network)
cfg = {"model": "glm-4.7-flash"}
hist = [{"q": "q1", "a": "a1"}]
body = json.loads(fastlane._openai_body(cfg, hist, "q2").decode())
check("openai body messages", len(body["messages"]) == 4 and body["model"] == "glm-4.7-flash")

# 8. VAULT resolver leaves literal key intact
check("api key literal passthrough", fastlane._resolve_api_key("sk-abc") == "sk-abc")

passed = sum(1 for _, c in ok if c)
print(f"\nRESULT: {passed}/{len(ok)} passed")
sys.exit(0 if passed == len(ok) else 1)
