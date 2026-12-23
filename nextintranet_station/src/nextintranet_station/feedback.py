"""Replies to a scanner, written as text with escapes."""

import re

_ESCAPE = re.compile(r"\\(?:[xX]([0-9a-fA-F]{2})|([rnte0\\]))")
_SIMPLE = {"r": b"\r", "n": b"\n", "t": b"\t", "e": b"\x1b", "0": b"\x00", "\\": b"\\"}


def decode_feedback(sequence: str) -> bytes:
    r"""``\xHH``, ``\r``, ``\n``, ``\t``, ``\e`` (ESC), ``\0`` and ``\\``; the same as in the web UI."""
    result = b""
    position = 0
    for match in _ESCAPE.finditer(sequence):
        result += sequence[position : match.start()].encode("utf-8")
        result += bytes([int(match[1], 16)]) if match[1] else _SIMPLE[match[2]]
        position = match.end()
    return result + sequence[position:].encode("utf-8")
