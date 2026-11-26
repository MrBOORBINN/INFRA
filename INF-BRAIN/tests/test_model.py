"""
Unit and integration tests for INF BRAIN 0.1 architecture
"""

import os
import sys
import tempfile
import unittest

# Ensure INF-BRAIN is on path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import torch
from config import InfBrainConfig
from tokenizer import MultilingualTokenizer
from model import InfBrainModel
from checkpoint import save_checkpoint, load_checkpoint
from generate import stream_generate


class TestInfBrain(unittest.TestCase):
    def setUp(self):
        self.config = InfBrainConfig(
            vocab_size=1024,
            max_seq_len=64,
            n_layers=2,
            n_heads=2,
            d_model=64,
            d_ff=128,
            dropout=0.0
        )
        self.tokenizer = MultilingualTokenizer(vocab_size=1024)
        self.model = InfBrainModel(self.config)

    def test_tokenizer_multilingual(self):
        test_strings = [
            "Hello, how can INFRA help you today?",
            "नमस्ते, मैं आपकी कैसे मदद कर सकता हूँ?",
            "Bhai kal kya program hai?",
            "કેમ છો, આજે શું નવું છે?"
        ]
        for s in test_strings:
            token_ids = self.tokenizer.encode(s)
            self.assertIsInstance(token_ids, list)
            self.assertGreater(len(token_ids), 0)
            decoded = self.tokenizer.decode(token_ids)
            self.assertIsInstance(decoded, str)

    def test_model_forward(self):
        batch_size = 2
        seq_len = 16
        input_ids = torch.randint(0, self.config.vocab_size, (batch_size, seq_len))
        targets = torch.randint(0, self.config.vocab_size, (batch_size, seq_len))

        # Forward with targets (calculating loss)
        logits, loss = self.model(input_ids, targets=targets)
        self.assertEqual(logits.shape, (batch_size, seq_len, self.config.vocab_size))
        self.assertIsNotNone(loss)
        self.assertTrue(torch.isfinite(loss))

        # Test backward pass
        loss.backward()
        for p in self.model.parameters():
            if p.requires_grad:
                self.assertIsNotNone(p.grad)

    def test_stream_generate(self):
        prompt = "Hello INFRA"
        generator = stream_generate(
            model=self.model,
            tokenizer=self.tokenizer,
            prompt=prompt,
            max_new_tokens=8,
            temperature=0.8,
            device="cpu"
        )
        tokens_received = list(generator)
        self.assertGreater(len(tokens_received), 0)

    def test_checkpoint_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            ckpt_path = os.path.join(tmpdir, "test_ckpt.pt")
            save_checkpoint(self.model, self.config, step=42, val_loss=1.23, save_path=ckpt_path)
            self.assertTrue(os.path.exists(ckpt_path))

            loaded_model, loaded_config, metadata = load_checkpoint(ckpt_path, device="cpu")
            self.assertEqual(metadata["step"], 42)
            self.assertEqual(loaded_config.d_model, self.config.d_model)


if __name__ == "__main__":
    unittest.main()
