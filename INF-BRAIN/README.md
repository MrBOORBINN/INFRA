# 🧠 INF BRAIN 0.1 — Independent Neural Language Model

INF BRAIN 0.1 is an original, token-based decoder-only Causal Transformer built completely from scratch in PyTorch. It operates independently with **zero Gemini API calls, zero Gemini SDK dependencies, and no fake simulated responses**.

---

## 📱 Google Colab Training on Android Phone (No PC Required)

Since training a deep neural network requires GPU acceleration and you are using an Android phone with 8 GB RAM:

1. **Open Google Colab**:
   - Open Chrome or your browser on your phone.
   - Go to [colab.research.google.com](https://colab.research.google.com).
2. **Open Notebook**:
   - Tap **Upload** and upload `INF_BRAIN_Colab.ipynb` (from this folder).
3. **Select Free GPU**:
   - In Colab menu, tap **Runtime** > **Change runtime type** > Select **T4 GPU** (Free).
4. **Run Training**:
   - Tap **Runtime** > **Run all**.
   - Colab will mount your **Google Drive** and train the model.
   - Checkpoints are saved automatically and persistently to:
     `/content/drive/MyDrive/INF_BRAIN_CHECKPOINTS/inf_brain_latest.pt`
5. **Decoupled Inference**:
   - While the model is training in Colab, the web app starts immediately and displays the honest training status:
     *"INF BRAIN is currently training. Chat will be available after the first model checkpoint is ready."*
   - Once training completes, download or place `inf_brain_latest.pt` in `INF-BRAIN/checkpoints/inf_brain_latest.pt`.

---

## ⚙️ Architecture Specifications

| Hyperparameter | Value | Description |
|---|---|---|
| **Architecture** | Causal Transformer | Decoder-only autoregressive GPT |
| **Vocab Size** | 8,192 | Multilingual byte/subword (English, Hindi, Hinglish, Gujarati) |
| **Context Length** | 512 tokens | Max receptive field |
| **Layers** | 6 | Transformer blocks with pre-LayerNorm |
| **Attention Heads** | 8 | Multi-head scaled dot-product attention |
| **Hidden Dimension** | 384 | Embedding and hidden dimension |
| **Feedforward Dimension** | 1,536 | 4x expansion with GELU activation |
| **Weight Tying** | Enabled | Tied input embeddings & output projection head |
| **User Quota** | 1,000 tokens | 12-hour server-authoritative refill cooldown |

---

## 🚀 Running Inference Locally

To run the standalone inference server:
```bash
pip install -r requirements.txt
python inference_server.py
```
Endpoint `/stream` serves SSE tokens.
Endpoint `/status` checks checkpoint readiness.
