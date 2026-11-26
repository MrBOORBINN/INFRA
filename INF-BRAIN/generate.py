"""
INF BRAIN 0.1 - Autoregressive Token-by-Token Generator
Supports streaming generation, temperature scaling, top-k, and nucleus top-p filtering.
"""

import torch
from torch.nn import functional as F
from typing import Generator, List, Optional
from model import InfBrainModel
from tokenizer import InfBrainTokenizer
from config import InfBrainConfig

def top_k_top_p_filtering(logits: torch.Tensor, top_k: int = 0, top_p: float = 1.0, filter_value: float = -float('Inf')) -> torch.Tensor:
    """Filters a distribution of logits using top-k and/or nucleus (top-p) filtering."""
    if top_k > 0:
        indices_to_remove = logits < torch.topk(logits, top_k)[0][..., -1, None]
        logits[indices_to_remove] = filter_value

    if top_p < 1.0:
        sorted_logits, sorted_indices = torch.sort(logits, descending=True)
        cumulative_probs = torch.cumsum(F.softmax(sorted_logits, dim=-1), dim=-1)

        # Remove tokens with cumulative probability above the threshold
        sorted_indices_to_remove = cumulative_probs > top_p
        # Shift the indices to the right to keep also the first token above the threshold
        sorted_indices_to_remove[..., 1:] = sorted_indices_to_remove[..., :-1].clone()
        sorted_indices_to_remove[..., 0] = 0

        indices_to_remove = sorted_indices_to_remove.scatter(1, sorted_indices, sorted_indices_to_remove)
        logits[indices_to_remove] = filter_value

    return logits

@torch.no_grad()
def stream_generate(
    model: InfBrainModel,
    tokenizer: InfBrainTokenizer,
    prompt: str,
    max_new_tokens: int = 256,
    temperature: float = 0.7,
    top_k: int = 40,
    top_p: float = 0.9,
    device: str = "cpu"
) -> Generator[str, None, None]:
    """
    Streams newly generated tokens one by one as readable strings.
    """
    model.eval()
    tokens = tokenizer.encode(prompt, add_special_tokens=True)
    if not tokens:
        tokens = [tokenizer.bos_id]

    idx = torch.tensor([tokens], dtype=torch.long, device=device)

    for _ in range(max_new_tokens):
        # Crop context if it exceeds block_size
        idx_cond = idx if idx.size(1) <= model.config.block_size else idx[:, -model.config.block_size:]
        
        # Forward pass to get logits for the last token
        logits, _ = model(idx_cond)
        logits = logits[:, -1, :] # (B, vocab_size)

        # Apply temperature
        if temperature > 0:
            logits = logits / temperature
            filtered_logits = top_k_top_p_filtering(logits, top_k=top_k, top_p=top_p)
            probs = F.softmax(filtered_logits, dim=-1)
            next_token = torch.multinomial(probs, num_samples=1)
        else:
            # Greedy decoding
            next_token = torch.argmax(logits, dim=-1, keepdim=True)

        token_id = next_token.item()

        # Stop if end-of-sequence token is reached
        if token_id == tokenizer.eos_id:
            break

        # Decode single token and yield
        token_str = tokenizer.decode([token_id], skip_special_tokens=True)
        if token_str:
            yield token_str

        # Append to sequence for next autoregressive step
        idx = torch.cat((idx, next_token), dim=1)

def generate_full(
    model: InfBrainModel,
    tokenizer: InfBrainTokenizer,
    prompt: str,
    max_new_tokens: int = 256,
    temperature: float = 0.7,
    top_k: int = 40,
    top_p: float = 0.9,
    device: str = "cpu"
) -> str:
    """Returns the full generated response text."""
    chunks = list(stream_generate(
        model, tokenizer, prompt, max_new_tokens, temperature, top_k, top_p, device
    ))
    return "".join(chunks)
