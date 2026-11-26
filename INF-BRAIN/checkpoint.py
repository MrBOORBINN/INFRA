"""
INF BRAIN 0.1 - Checkpoint Manager
Handles atomic checkpoint saving, loading, metadata logging, and Google Drive persistence.
"""

import os
import time
import torch
from typing import Dict, Any, Optional
from config import InfBrainConfig
from model import InfBrainModel

CHECKPOINTS_DIR = os.path.join(os.path.dirname(__file__), "checkpoints")

class CheckpointManager:
    @staticmethod
    def ensure_dir(dir_path: str = CHECKPOINTS_DIR):
        os.makedirs(dir_path, exist_ok=True)

    @staticmethod
    def save_checkpoint(
        model: InfBrainModel,
        optimizer: Optional[torch.optim.Optimizer],
        step: int,
        loss: float,
        config: InfBrainConfig,
        filepath: Optional[str] = None,
        google_drive_path: Optional[str] = None
    ) -> str:
        """Saves model weights and training state atomically."""
        CheckpointManager.ensure_dir()
        if not filepath:
            filepath = os.path.join(CHECKPOINTS_DIR, f"inf_brain_step_{step}.pt")

        checkpoint_data = {
            "model_state_dict": model.state_dict(),
            "optimizer_state_dict": optimizer.state_dict() if optimizer else None,
            "step": step,
            "loss": loss,
            "config": config.__dict__,
            "timestamp": time.time(),
            "version": "0.1.0"
        }

        # Save to temporary file first, then atomically rename to prevent corruption
        temp_path = f"{filepath}.tmp"
        torch.save(checkpoint_data, temp_path)
        os.replace(temp_path, filepath)

        # Also update 'latest' pointer atomically
        latest_path = os.path.join(os.path.dirname(filepath), "inf_brain_latest.pt")
        latest_tmp = f"{latest_path}.tmp"
        torch.save(checkpoint_data, latest_tmp)
        os.replace(latest_tmp, latest_path)

        # Copy to Google Drive if mounted in Colab (atomic save)
        if google_drive_path and os.path.exists(os.path.dirname(google_drive_path)):
            try:
                gdrive_tmp = f"{google_drive_path}.tmp"
                torch.save(checkpoint_data, gdrive_tmp)
                os.replace(gdrive_tmp, google_drive_path)
                print(f"[Checkpoint] Synced to Google Drive atomically: {google_drive_path}")
            except Exception as e:
                print(f"[Checkpoint] Warning: Could not sync to Google Drive: {e}")

        return filepath

    @staticmethod
    def is_checkpoint_available(filepath: Optional[str] = None) -> bool:
        """Verifies if a valid checkpoint file exists on disk."""
        target = filepath or os.path.join(CHECKPOINTS_DIR, "inf_brain_latest.pt")
        return os.path.exists(target) and os.path.getsize(target) > 1024

    @staticmethod
    def load_checkpoint(
        filepath: Optional[str] = None,
        device: str = "cpu"
    ) -> Tuple[InfBrainModel, InfBrainConfig, Dict[str, Any]]:
        """Loads model and config from a saved checkpoint."""
        target = filepath or os.path.join(CHECKPOINTS_DIR, "inf_brain_latest.pt")
        if not os.path.exists(target):
            raise FileNotFoundError(f"INF BRAIN checkpoint not found at: {target}")

        checkpoint_data = torch.load(target, map_location=device)
        config_dict = checkpoint_data.get("config", {})
        config = InfBrainConfig(**{k: v for k, v in config_dict.items() if hasattr(InfBrainConfig, k)})
        
        model = InfBrainModel(config)
        model.load_state_dict(checkpoint_data["model_state_dict"])
        model.to(device)
        model.eval()

        return model, config, checkpoint_data
