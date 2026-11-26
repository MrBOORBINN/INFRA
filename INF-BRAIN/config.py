"""
INF BRAIN 0.1 - Model Configuration
Defines hyperparameters for the custom decoder-only Transformer.
Optimized for mobile CPU inference and Google Colab free GPU training.
"""

from dataclasses import dataclass
from typing import Optional

@dataclass
class InfBrainConfig:
    # Model architecture
    vocab_size: int = 8192         # Multilingual subword vocabulary (English, Hindi, Gujarati, Unicode)
    block_size: int = 512          # Context window length (maximum sequence length)
    n_layer: int = 6               # Number of Transformer decoder layers
    n_head: int = 8                # Number of attention heads
    n_embd: int = 384              # Embedding dimension (must be divisible by n_head)
    dropout: float = 0.1           # Dropout probability
    bias: bool = False             # Use bias in Linear and LayerNorm layers (False like LLaMA/GPT-3)
    
    # Generation parameters
    temperature: float = 0.7       # Sampling temperature (0.0 = greedy, 1.0 = creative)
    top_k: int = 40                # Top-K filtering
    top_p: float = 0.9             # Nucleus top-P filtering
    max_new_tokens: int = 256      # Default maximum generation tokens per response

    # Quota & Token limits
    token_limit_per_session: int = 1000     # 1000 tokens quota limit
    refill_interval_seconds: int = 43200    # 12 hours refill interval (12 * 3600)

    # Device & Training defaults
    device: str = "cpu"            # 'cuda' on Colab GPU, 'cpu' on Android/Server
    dtype: str = "float32"         # 'float16' / 'bfloat16' for GPU, 'float32' for CPU
