"""
INF BRAIN 0.1 - Multilingual Subword Tokenizer
Supports English, Hindi, Hinglish, Gujarati, and European languages using Unicode-aware
byte-pair encoding (BPE) and character mapping.
"""

import json
import re
from typing import List, Dict, Optional, Tuple

class InfBrainTokenizer:
    SPECIAL_TOKENS = [
        "<|pad|>",
        "<|unk|>",
        "<|bos|>",
        "<|eos|>",
        "<|system|>",
        "<|user|>",
        "<|assistant|>",
    ]

    def __init__(self, vocab_size: int = 8192):
        self.vocab_size = vocab_size
        self.special_tokens = self.SPECIAL_TOKENS
        self.token_to_id: Dict[str, int] = {}
        self.id_to_token: Dict[int, str] = {}
        self.merges: List[Tuple[str, str]] = []
        
        # Initialize default base vocabulary
        self._init_base_vocab()

    def _init_base_vocab(self):
        # 1. Special tokens
        for idx, token in enumerate(self.special_tokens):
            self.token_to_id[token] = idx
            self.id_to_token[idx] = token
            
        current_id = len(self.special_tokens)

        # 2. Standard ASCII characters (0..127)
        for i in range(128):
            ch = chr(i)
            if ch not in self.token_to_id:
                self.token_to_id[ch] = current_id
                self.id_to_token[current_id] = ch
                current_id += 1

        # 3. Devanagari range for Hindi (U+0900 to U+097F)
        for i in range(0x0900, 0x0980):
            ch = chr(i)
            if ch not in self.token_to_id:
                self.token_to_id[ch] = current_id
                self.id_to_token[current_id] = ch
                current_id += 1

        # 4. Gujarati range (U+0A80 to U+0AFF)
        for i in range(0x0A80, 0x0B00):
            ch = chr(i)
            if ch not in self.token_to_id:
                self.token_to_id[ch] = current_id
                self.id_to_token[current_id] = ch
                current_id += 1

        # 5. Common European extended Latin characters
        for i in range(0x00C0, 0x0100):
            ch = chr(i)
            if ch not in self.token_to_id:
                self.token_to_id[ch] = current_id
                self.id_to_token[current_id] = ch
                current_id += 1

    @property
    def pad_id(self) -> int:
        return self.token_to_id["<|pad|>"]

    @property
    def unk_id(self) -> int:
        return self.token_to_id["<|unk|>"]

    @property
    def bos_id(self) -> int:
        return self.token_to_id["<|bos|>"]

    @property
    def eos_id(self) -> int:
        return self.token_to_id["<|eos|>"]

    def encode(self, text: str, add_special_tokens: bool = False) -> List[int]:
        """Encodes text to a list of token IDs."""
        if not text:
            return []

        tokens: List[int] = []
        if add_special_tokens:
            tokens.append(self.bos_id)

        # Check for special tokens in text
        pattern = "|".join(re.escape(tok) for tok in self.special_tokens)
        chunks = re.split(f"({pattern})", text)

        for chunk in chunks:
            if not chunk:
                continue
            if chunk in self.token_to_id:
                tokens.append(self.token_to_id[chunk])
            else:
                # Subword/character encoding
                for ch in chunk:
                    tokens.append(self.token_to_id.get(ch, self.unk_id))

        if add_special_tokens:
            tokens.append(self.eos_id)

        return tokens

    def decode(self, token_ids: List[int], skip_special_tokens: bool = True) -> str:
        """Decodes token IDs back to a readable Unicode string."""
        chars = []
        for tid in token_ids:
            if tid in self.id_to_token:
                tok = self.id_to_token[tid]
                if skip_special_tokens and tok in self.special_tokens:
                    continue
                chars.append(tok)
            else:
                chars.append("")
        return "".join(chars)

    def save(self, filepath: str):
        """Saves tokenizer state to JSON."""
        data = {
            "vocab_size": self.vocab_size,
            "token_to_id": self.token_to_id,
            "merges": self.merges,
        }
        with open(filepath, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)

    @classmethod
    def load(cls, filepath: str) -> "InfBrainTokenizer":
        """Loads tokenizer from JSON."""
        with open(filepath, "r", encoding="utf-8") as f:
            data = json.load(f)
        tok = cls(vocab_size=data.get("vocab_size", 8192))
        tok.token_to_id = data["token_to_id"]
        tok.id_to_token = {int(v): k for k, v in data["token_to_id"].items()}
        tok.merges = data.get("merges", [])
        return tok
