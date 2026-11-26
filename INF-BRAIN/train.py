"""
INF BRAIN 0.1 - Training Engine
Trains the Causal Transformer on custom dataset with AdamW, gradient clipping,
loss monitoring, and checkpoint saving.
"""

import os
import time
import argparse
import torch
from config import InfBrainConfig
from model import InfBrainModel
from tokenizer import InfBrainTokenizer
from dataset import InfBrainDataset
from checkpoint import CheckpointManager

def estimate_loss(model, dataset, eval_iters=10, batch_size=4, device="cpu"):
    out = {}
    model.eval()
    with torch.no_grad():
        for split in ['train', 'val']:
            losses = torch.zeros(eval_iters)
            for k in range(eval_iters):
                X, Y = dataset.get_batch(split, batch_size=batch_size, device=device)
                _, loss = model(X, Y)
                losses[k] = loss.item()
            out[split] = losses.mean().item()
    model.train()
    return out

def train(
    max_iters: int = 500,
    eval_interval: int = 50,
    save_interval: int = 100,
    batch_size: int = 4,
    learning_rate: float = 3e-4,
    device: str = "cuda" if torch.cuda.is_available() else "cpu",
    google_drive_dir: str = None
):
    print("=" * 60)
    print("INF BRAIN 0.1 - TRAINING ENGINE")
    print(f"Device: {device.upper()} | Max Iters: {max_iters} | Batch Size: {batch_size}")
    print("=" * 60)

    # 1. Initialize Tokenizer & Dataset
    tokenizer = InfBrainTokenizer()
    dataset = InfBrainDataset(tokenizer, block_size=256)
    print(f"[Dataset] Corpus loaded: {len(dataset.tokens)} tokens.")

    # 2. Initialize Model
    config = InfBrainConfig(
        vocab_size=tokenizer.vocab_size,
        block_size=256,
        n_layer=4,
        n_head=4,
        n_embd=256,
        device=device
    )
    model = InfBrainModel(config).to(device)
    print(f"[Model] Initialized INF BRAIN with {model.get_num_params() / 1e6:.2f}M parameters.")

    # 3. Setup Optimizer & Mixed Precision Scaler (2x-3x faster on Colab GPU)
    optimizer = torch.optim.AdamW(model.parameters(), lr=learning_rate, betas=(0.9, 0.95), weight_decay=1e-1)
    use_amp = (device == "cuda")
    scaler = torch.cuda.amp.GradScaler(enabled=use_amp)

    # 4. Training Loop
    start_time = time.time()
    for iter_num in range(1, max_iters + 1):
        step_start = time.time()

        # Evaluate loss periodically
        if iter_num % eval_interval == 0 or iter_num == 1:
            losses = estimate_loss(model, dataset, eval_iters=5, batch_size=batch_size, device=device)
            elapsed = time.time() - start_time
            print(f"Step {iter_num:4d}/{max_iters} | Train Loss: {losses['train']:.4f} | Val Loss: {losses['val']:.4f} | Elapsed: {elapsed:.1f}s")

        # Save checkpoint periodically
        if iter_num % save_interval == 0 or iter_num == max_iters:
            drive_dest = None
            if google_drive_dir and os.path.exists(google_drive_dir):
                drive_dest = os.path.join(google_drive_dir, "inf_brain_latest.pt")

            ckpt_path = CheckpointManager.save_checkpoint(
                model=model,
                optimizer=optimizer,
                step=iter_num,
                loss=losses['train'] if 'losses' in locals() else 0.0,
                config=config,
                google_drive_path=drive_dest
            )
            print(f"[Checkpoint] Saved atomically: {ckpt_path}")

        # Fetch batch and forward pass with mixed-precision autocast
        xb, yb = dataset.get_batch('train', batch_size=batch_size, device=device)
        optimizer.zero_grad(set_to_none=True)

        if use_amp:
            with torch.cuda.amp.autocast(dtype=torch.float16):
                logits, loss = model(xb, yb)
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            scaler.step(optimizer)
            scaler.update()
        else:
            logits, loss = model(xb, yb)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()

        if iter_num % 10 == 0:
            step_time = time.time() - step_start
            tokens_per_sec = (batch_size * 256) / max(1e-5, step_time)
            # Lightweight progress heartbeat
            if iter_num % eval_interval != 0:
                print(f"Step {iter_num:4d} | Loss: {loss.item():.4f} | Throughput: {tokens_per_sec:.0f} tokens/s")

    print("=" * 60)
    print("Training Complete! Latest model checkpoint is ready for deployment.")
    print("=" * 60)

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Train INF BRAIN 0.1")
    parser.add_argument("--iters", type=int, default=300, help="Maximum training iterations")
    parser.add_argument("--batch_size", type=int, default=4, help="Batch size")
    parser.add_argument("--device", type=str, default="cuda" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--drive_dir", type=str, default=None, help="Google Drive path for checkpoint sync")
    args = parser.parse_args()

    train(
        max_iters=args.iters,
        batch_size=args.batch_size,
        device=args.device,
        google_drive_dir=args.drive_dir
    )
