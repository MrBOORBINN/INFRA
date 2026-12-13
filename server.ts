import http from "http";
import path from "path";
import express from "express";
import { createServer as createViteServer } from "vite";
import { WebSocketServer, WebSocket } from "ws";
import { createInfraApp } from "./server/createApp";
import { verifyRawFirebaseIdToken } from "./server/firebaseAdmin";
import { resolveServerAgePolicy } from "./server/agePolicy";
import { LiveVoiceBridge, VoiceLanguageMode } from "./server/liveVoiceBridge";
import { checkRateLimit } from "./server/httpSecurity";
import {
  resolveAnthropicApiKey,
  resolveGeminiApiKey,
  resolveOpenAIApiKey,
} from "./server/aiProviders";

async function startServer() {
  const PORT = Math.max(1, Number(process.env.PORT) || 3000);

  const app = await createInfraApp({
    onBeforeErrorHandler: async (expressApp) => {
      if (process.env.NODE_ENV !== "production") {
        const vite = await createViteServer({
          server: { middlewareMode: true, hmr: false },
          appType: "spa",
        });
        expressApp.use(vite.middlewares);
      } else {
        const distPath = path.join(process.cwd(), "dist");
        expressApp.use(express.static(distPath));
        expressApp.use((req, res, next) => {
          if (req.method === "GET") {
            res.sendFile(path.join(distPath, "index.html"));
          } else {
            next();
          }
        });
      }
    },
  });

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (request, socket, head) => {
    const pathname = (request.url || "").split("?")[0];
    if (pathname === "/api/live-voice") {
      const clientIp = request.socket?.remoteAddress || "unknown";
      if (!checkRateLimit(`ws:${clientIp}`, 20, 60_000)) {
        socket.write("HTTP/1.1 429 Too Many Requests\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit("connection", ws, request);
      });
    }
  });

  wss.on("connection", (clientWs: WebSocket, _req) => {
    let bridge: LiveVoiceBridge | null = null;
    let initialized = false;

    const initTimeout = setTimeout(() => {
      if (!initialized && clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify({ type: "error", code: "INIT_TIMEOUT", message: "Voice initialization timed out." }));
        clientWs.close(4001, "Init timeout");
      }
    }, 10000);

    clientWs.on("message", async (rawData) => {
      const text = rawData.toString();
      if (!initialized) {
        let parsed: any;
        try {
          parsed = JSON.parse(text);
        } catch {
          return;
        }
        if (parsed?.type !== "init") return;

        initialized = true;
        clearTimeout(initTimeout);

        const token = typeof parsed.token === "string" ? parsed.token.trim() : "";
        const authUser = token ? await verifyRawFirebaseIdToken(token) : null;
        if (!authUser || !authUser.uid) {
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(
              JSON.stringify({
                type: "error",
                code: "UNAUTHORIZED",
                message: "Unauthorized: Valid authentication required for live voice.",
              })
            );
            clientWs.close(4001, "Unauthorized");
          }
          return;
        }
        if (authUser.isAnonymous || (authUser.signInProvider === "password" && authUser.emailVerified !== true)) {
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(
              JSON.stringify({
                type: "error",
                code: authUser.isAnonymous ? "GUEST_FORBIDDEN" : "EMAIL_VERIFICATION_REQUIRED",
                message: authUser.isAnonymous
                  ? "Guest sessions are disabled. Sign in for Live Voice."
                  : "Email verification required before using Live Voice.",
              })
            );
            clientWs.close(4003, "Verification required");
          }
          return;
        }

        const agePolicy = await resolveServerAgePolicy({
          uid: authUser.uid,
          email: authUser.email,
          emailVerified: authUser.emailVerified,
          customAttributes: authUser.customAttributes,
        });
        if (agePolicy.blocked) {
          clientWs.send(
            JSON.stringify({
              type: "error",
              code: "AGE_ELIGIBILITY_BLOCKED",
              message: "Account activation is unavailable due to age eligibility requirements.",
            })
          );
          clientWs.close(4003, "Account activation blocked");
          return;
        }

        const languageMode: VoiceLanguageMode =
          parsed.languageMode === "hindi" || parsed.languageMode === "english" ? parsed.languageMode : "auto";

        bridge = new LiveVoiceBridge({
          clientWs,
          uid: authUser.uid,
          userDisplayName: typeof parsed.userDisplayName === "string" ? parsed.userDisplayName.slice(0, 80) : "Friend",
          languageMode,
          agePolicy,
          initialHistory: Array.isArray(parsed.history) ? parsed.history.slice(-12) : [],
        });

        await bridge.start();
        return;
      }

      bridge?.handleClientMessage(text);
    });

    clientWs.on("close", () => {
      clearTimeout(initTimeout);
      bridge?.close();
      bridge = null;
    });

    clientWs.on("error", () => {
      clearTimeout(initTimeout);
      bridge?.close();
      bridge = null;
    });
  });

  httpServer.listen(PORT, "0.0.0.0", () => {
    const hasGemini = Boolean(resolveGeminiApiKey());
    const hasOpenAI = Boolean(resolveOpenAIApiKey());
    const hasClaude = Boolean(resolveAnthropicApiKey());
    console.log(
      `INFRA Server running on http://localhost:${PORT} (Claude: ${hasClaude ? "configured" : "unset"}, ChatGPT/Codex: ${hasOpenAI ? "configured" : "unset"}, Gemini: ${hasGemini ? "configured" : "unset"})`
    );
  });
}

startServer();
