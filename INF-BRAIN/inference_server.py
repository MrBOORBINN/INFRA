"""
INF BRAIN 0.1 - Lightweight HTTP & SSE Inference Server
Provides low-latency token streaming and lazy model checkpoint loading.
"""

import os
import sys
import json
import asyncio
from typing import Optional, AsyncGenerator

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import StreamingResponse, JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

# Add current directory to path
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from config import InfBrainConfig
from tokenizer import MultilingualTokenizer
from model import InfBrainModel
from checkpoint import load_checkpoint, get_latest_checkpoint_path
from generate import stream_generate

app = FastAPI(title="INF BRAIN 0.1 Inference Engine", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Global lazy model state
_model: Optional[InfBrainModel] = None
_tokenizer: Optional[MultilingualTokenizer] = None
_config: Optional[InfBrainConfig] = None
_device: str = "cpu"
_load_lock = asyncio.Lock()
_loaded_checkpoint_path: Optional[str] = None


def get_device() -> str:
    import torch
    if torch.cuda.is_available():
        return "cuda"
    return "cpu"


async def get_or_load_model() -> tuple[Optional[InfBrainModel], MultilingualTokenizer, InfBrainConfig]:
    """Lazy model loader with mutex lock to prevent concurrent loading."""
    global _model, _tokenizer, _config, _device, _loaded_checkpoint_path

    async with _load_lock:
        if _tokenizer is None:
            _tokenizer = MultilingualTokenizer()

        if _config is None:
            _config = InfBrainConfig()

        if _model is not None:
            return _model, _tokenizer, _config

        _device = get_device()
        checkpoint_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "checkpoints")
        latest_path = get_latest_checkpoint_path(checkpoint_dir)

        # Also check env override or Google Drive sync path
        env_ckpt = os.environ.get("INF_BRAIN_CHECKPOINT")
        if env_ckpt and os.path.exists(env_ckpt):
            latest_path = env_ckpt

        if not latest_path or not os.path.exists(latest_path):
            return None, _tokenizer, _config

        try:
            print(f"[INF-BRAIN] Lazy loading checkpoint from {latest_path} on {_device}...")
            _model, _config, metadata = load_checkpoint(latest_path, device=_device)
            _loaded_checkpoint_path = latest_path
            print(f"[INF-BRAIN] Successfully loaded model with {_model.count_parameters():,} parameters (Step {metadata.get('step', 0)}).")
        except Exception as e:
            print(f"[INF-BRAIN] Error loading checkpoint: {e}", file=sys.stderr)
            _model = None

        return _model, _tokenizer, _config


class GenerateRequest(BaseModel):
    prompt: str
    max_new_tokens: int = 512
    temperature: float = 0.7
    top_k: int = 50
    top_p: float = 0.9
    user_id: Optional[str] = None


@app.get("/status")
async def status():
    """Inspects INF-BRAIN availability and checkpoint status."""
    global _model, _loaded_checkpoint_path, _device
    checkpoint_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "checkpoints")
    latest_path = get_latest_checkpoint_path(checkpoint_dir)
    has_checkpoint = latest_path is not None and os.path.exists(latest_path)

    return {
        "engine": "INF BRAIN 0.1",
        "status": "ready" if (_model is not None or has_checkpoint) else "training_in_progress",
        "is_loaded": _model is not None,
        "device": _device,
        "checkpoint_available": has_checkpoint,
        "checkpoint_path": _loaded_checkpoint_path or latest_path,
        "message": (
            "INF BRAIN 0.1 is ready for inference."
            if (_model is not None or has_checkpoint)
            else "INF BRAIN is currently training. Chat will be available after the first model checkpoint is ready."
        )
    }


async def sse_token_stream(
    model: InfBrainModel,
    tokenizer: MultilingualTokenizer,
    prompt: str,
    max_new_tokens: int,
    temperature: float,
    top_k: int,
    top_p: float
) -> AsyncGenerator[str, None]:
    """Generates SSE token stream."""
    try:
        for token_text in stream_generate(
            model=model,
            tokenizer=tokenizer,
            prompt=prompt,
            max_new_tokens=max_new_tokens,
            temperature=temperature,
            top_k=top_k,
            top_p=top_p,
            device=_device
        ):
            payload = json.dumps({"type": "token", "content": token_text})
            yield f"data: {payload}\n\n"
            await asyncio.sleep(0.01)

        yield f"data: [DONE]\n\n"
    except Exception as e:
        err_payload = json.dumps({"type": "error", "message": str(e)})
        yield f"data: {err_payload}\n\n"


@app.post("/stream")
async def stream(req: GenerateRequest):
    """Streams generated tokens via Server-Sent Events."""
    model, tokenizer, config = await get_or_load_model()

    if model is None:
        async def training_status_stream():
            msg = "INF BRAIN is currently training. Chat will be available after the first model checkpoint is ready."
            yield f"data: {json.dumps({'type': 'status', 'content': msg})}\n\n"
            yield f"data: [DONE]\n\n"

        return StreamingResponse(
            training_status_stream(),
            media_type="text/event-stream"
        )

    return StreamingResponse(
        sse_token_stream(
            model=model,
            tokenizer=tokenizer,
            prompt=req.prompt,
            max_new_tokens=min(req.max_new_tokens, config.max_tokens_per_request),
            temperature=req.temperature,
            top_k=req.top_k,
            top_p=req.top_p
        ),
        media_type="text/event-stream"
    )


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("INF_BRAIN_PORT", 8000))
    uvicorn.run("inference_server:app", host="0.0.0.0", port=port, reload=False)
