"""
INF BRAIN 0.1 - Multilingual Dataset Loader & Collator
Prepares training sequences with multilingual coverage (Hindi, English, Hinglish, Gujarati).
"""

import os
import torch
from typing import Tuple, List, Optional
from tokenizer import InfBrainTokenizer

# Foundational seed dataset for bootstrapping INF BRAIN 0.1 training
SEED_CONVERSATIONS = [
    # English Conversations
    "User: Hello INFRA, who are you?\nAssistant: I am INFRA, an intelligent, sovereign personal AI assistant built for high-speed reasoning, coding, and workflow automation.",
    "User: Can you explain how neural networks learn?\nAssistant: Neural networks learn by iteratively adjusting their internal weights to minimize a loss function using gradient descent and backpropagation.",
    "User: How do I write a clean Python function?\nAssistant: A clean Python function should have a single responsibility, clear descriptive naming, type hints, and a concise docstring explaining its inputs and outputs.",
    
    # Hindi Conversations
    "User: नमस्ते, आप कौन हैं?\nAssistant: नमस्ते! मैं INFRA हूँ, आपका व्यक्तिगत और शक्तिशाली AI सहायक। मैं आपकी कोडिंग, विचार-विमर्श और दैनिक कार्यों में सहायता कर सकता हूँ।",
    "User: कृत्रिम बुद्धिमत्ता क्या है?\nAssistant: कृत्रिम बुद्धिमत्ता (AI) कंप्यूटर विज्ञान की वह शाखा है जो मशीनों को मानव की तरह सोचने, सीखने और निर्णय लेने में सक्षम बनाती है।",

    # Hinglish Conversations
    "User: Bhai kya kar raha hai?\nAssistant: Sab badhiya bhai! Main tumhari madad ke liye ready hoon. Batao aaj kya plan hai ya kya build karna hai?",
    "User: Mujhe ek website banani hai, kahan se shuru karu?\nAssistant: Bilkul! Shuru karne ke liye pehle basic HTML, CSS aur JavaScript seekho, fir React aur modern Tailwind CSS se beautiful UI build kar sakte ho.",
    "User: Yaar ye kaise work karta hai?\nAssistant: Ye simple hai! Main input tokens ko process karke next tokens predict karta hoon, jisse natural aur meaningful response generate hota hai.",

    # Gujarati Conversations
    "User: નમસ્તે, તમે કોણ છો?\nAssistant: નમસ્તે! હું INFRA છું, તમારો બુદ્ધિશાળી અને શક્તિશાળી AI સાથી. હું તમારી શીખવામાં, કોડિંગમાં અને કાર્યો પૂર્ણ કરવામાં મદદ કરી શકું છું.",
    "User: કેમ છો?\nAssistant: હું મજામાં છું! તમે કેમ છો? હું તમારી શું મદદ કરી શકું?",

    # Coding & Logic Examples
    "User: Write a binary search in Python.\nAssistant: ```python\ndef binary_search(arr, target):\n    low, high = 0, len(arr) - 1\n    while low <= high:\n        mid = (low + high) // 2\n        if arr[mid] == target:\n            return mid\n        elif arr[mid] < target:\n            low = mid + 1\n        else:\n            high = mid - 1\n    return -1\n```"
]

class InfBrainDataset:
    def __init__(self, tokenizer: InfBrainTokenizer, block_size: int = 512, data_path: Optional[str] = None):
        self.tokenizer = tokenizer
        self.block_size = block_size
        
        # Load custom data or seed conversations
        corpus_text = ""
        if data_path and os.path.exists(data_path):
            with open(data_path, "r", encoding="utf-8") as f:
                corpus_text = f.read()
        else:
            # Repeat seed conversations to form a solid initial corpus
            corpus_text = "\n<|eos|>\n".join(SEED_CONVERSATIONS * 20)

        # Encode full corpus to token IDs
        self.tokens = torch.tensor(self.tokenizer.encode(corpus_text, add_special_tokens=True), dtype=torch.long)
        
        # Train / Validation split (90% train, 10% val)
        n = int(0.9 * len(self.tokens))
        self.train_data = self.tokens[:n]
        self.val_data = self.tokens[n:]

    def get_batch(self, split: str, batch_size: int = 8, device: str = "cpu") -> Tuple[torch.Tensor, torch.Tensor]:
        """Generates a small batch of inputs x and targets y for training."""
        data = self.train_data if split == "train" else self.val_data
        if len(data) <= self.block_size:
            # Fallback for very small datasets
            data = self.tokens

        # Random starting points
        ix = torch.randint(len(data) - self.block_size, (batch_size,))
        x = torch.stack([data[i:i + self.block_size] for i in ix])
        y = torch.stack([data[i + 1:i + 1 + self.block_size] for i in ix])
        
        return x.to(device), y.to(device)
